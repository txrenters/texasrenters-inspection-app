'use client';

import { type GroupDate, planStartRange, type Quarter, quarterFirstDay } from '@texasrenters/shared';
import { useId, useMemo, useState } from 'react';

import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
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
import { businessToday } from '@/lib/clock';
import { formatRelative } from '@/lib/format';
import { formatShortDay, latestStartFor, planStartShortcuts, visitDaysFrom } from '@/lib/planning';
import { useGroupTemplates, usePlanTechnicians, type PlanDay, type PlanQuarter, type PlanStop } from '@/lib/planning-queries';
import { cn } from '@/lib/utils';

import { bookedMoveDates, PlanGroupDates, useGroupDates } from './plan-group-dates';

/** Who to send out and the first day, as the Build dialog hands them over. */
export interface PlanBuildChoice {
  technicianIds: string[];
  /** `YYYY-MM-DD`: any day the office chose (2026-12-19); the plan's own start until then. */
  startsOn: string;
  /**
   * Send the visits out to nobody: not on a phone, and into Jobber's Unassigned
   * list for the office to hand out there (the office, 2026-09-29). Nobody is
   * chosen then, and `technicianIds` is empty.
   *
   * Asked here rather than at publish time because it is stored on the plan: a
   * visit reaches Jobber minutes to hours after publishing, and the answer has
   * to be waiting for it.
   */
  jobberUnassigned: boolean;
  /**
   * Visits in a day: the planner fills to this where the driving allows. Null
   * when the quarter is laid out from a template, which sets each day itself
   * (the office, 2026-10-01): the question is not asked, and nothing is sent.
   */
  stopsPerDay: number | null;
  /** Zones left out of the build, by number. */
  excludedZones: string[];
  /**
   * One of the office's group templates, whose groups are the days (the
   * office, 2026-09-30); null for the planner's own grouping.
   */
  groupTemplateId: string | null;
  /**
   * The dates chosen for the template's groups (the office, 2026-12-24); an
   * empty list clears the plan's. Left out when there is nothing to say, or
   * the groups could not be read, and the plan keeps what it has.
   */
  groupDates?: GroupDate[];
  /**
   * For a quarter under way, the first day a regrouped visit may be given
   * (the office, 2026-10-15: regroup "starting next week"); left out, today.
   * The days before it keep what they hold.
   */
  firstDay?: string;
  /**
   * Visit on Mondays too, rather than keep each Monday from the plan's second
   * week free for rescheduled visits (the office, 2026-10-15: "an option too to
   * use all mondays if we wanted"). Kept on the plan for the next rebuild.
   */
  useMondays: boolean;
}

/**
 * What a day may hold, and what it costs.
 *
 * Measured on the office's own Q4: at ten a day, 41 of 47 days come out
 * exactly full at a five-minute median hop between properties. Twelve is
 * offered because the planner allows it, but ten occupied visits already fill
 * about 5.7 hours of a six-hour day once the driving is counted -- twelve does
 * not fit unless the day is mostly HVAC.
 */
export const DAY_SIZES = [9, 10, 12] as const;

/**
 * The zones a quarter can leave out. Zone 5 is not part of the benefit package
 * at all (the office, 2026-10-02), so it has no visits to leave out.
 */
export const PLAN_ZONES = ['1', '2', '3', '4'] as const;

const NO_DATES: readonly GroupDate[] = [];
const NO_DAYS: readonly PlanDay[] = [];
const NO_STOPS: readonly PlanStop[] = [];

/**
 * Who to send out, and from which day, asked before a quarter is built.
 *
 * The office (2026-09-19): "before generating ... it should ask for the
 * technicians so a list of technicians will appear then with check box we can
 * select who", and the first day. Two questions, no more: the office found a
 * form of visit minutes and closed days confusing (2026-09-16). The first time
 * the crew on the planning profiles is ticked; a rebuild starts from the plan's
 * own choice. The first day was one of three, fifteen days either side of the
 * quarter's, until the office asked for any (2026-12-19).
 */
export function PlanBuildDialog({
  open,
  onOpenChange,
  quarter,
  label,
  rebuild,
  chosen = [],
  startsOn = null,
  jobberUnassigned = false,
  groupTemplate = null,
  groupTemplateRevision = null,
  groupDates: planGroupDates = NO_DATES,
  planId = null,
  planDays = NO_DAYS,
  planStops = NO_STOPS,
  stopsPerDay: planStopsPerDay = null,
  underWay = false,
  closedDays = [],
  useMondays: planUseMondays = false,
  visitCount = null,
  pending = false,
  onBuild,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  quarter: Quarter;
  /** "Q4 2026". */
  label: string;
  /** Rebuilding a plan there is, rather than building the first. */
  rebuild: boolean;
  /** The technicians the plan was last built for; empty, the crew. */
  chosen?: readonly string[];
  /** The plan's own first day, when it has one. */
  startsOn?: string | null;
  /** The plan's own answer, so a rebuild opens on the last one given. */
  jobberUnassigned?: boolean;
  /** The group template the plan was last laid out from, when it was. */
  groupTemplate?: PlanQuarter['groupTemplate'];
  /** That template's revision when it was. */
  groupTemplateRevision?: number | null;
  /** The dates chosen for that template's groups, so a rebuild opens on them. */
  groupDates?: readonly GroupDate[];
  /** The plan itself, its days and its visits: which groups are left to lay out, and which days have room. */
  planId?: string | null;
  planDays?: readonly PlanDay[];
  planStops?: readonly PlanStop[];
  /** The plan's own visits a day, so a rebuild opens on the last one given rather than on nine. */
  stopsPerDay?: number | null;
  /**
   * A published quarter: its visits already have days, and a rebuild groups
   * only the ones without -- from the day asked, so the office can unschedule
   * from a day and group again from it (2026-10-15).
   */
  underWay?: boolean;
  /** The days the plan is closed besides weekends and US holidays: what "how many days" counts past. */
  closedDays?: readonly string[];
  /** The plan's own answer, so a rebuild opens on it. */
  useMondays?: boolean;
  /** The plan's visits, for how many days they take; null for a quarter not built yet. */
  visitCount?: number | null;
  pending?: boolean;
  onBuild: (choice: PlanBuildChoice) => void;
}) {
  const technicians = usePlanTechnicians(open);
  const today = businessToday();
  const startRange = planStartRange(quarter);
  const shortcuts = planStartShortcuts(quarter, today);
  const daySizeName = useId();
  // What the coordinator changed; until then, the plan's choice or the crew.
  const [picked, setPicked] = useState<Set<string> | null>(null);
  const [start, setStart] = useState<string | null>(null);
  // `null` until it is touched, so the plan's own answer shows through — the
  // same shape as `picked` and `start` above, and for the same reason: this is
  // stored on the plan and so has a previous answer to fall back to.
  const [unassigned, setUnassigned] = useState<boolean | null>(null);
  const sendUnassigned = unassigned ?? jobberUnassigned;
  /**
   * The plan's own answer when it has one the dialog offers, else nine, the
   * planner's own default. This is the control that actually moves the number
   * of days in a quarter -- the grouping radius never did. `null` until
   * touched, like the rest: a rebuild used to reopen on nine whatever the
   * quarter had been built with.
   */
  const openingSize = DAY_SIZES.find((size) => size === planStopsPerDay) ?? 9;
  const [pickedSize, setStopsPerDay] = useState<number | null>(null);
  const stopsPerDay = pickedSize ?? openingSize;
  const [skipped, setSkipped] = useState<Set<string>>(new Set());
  // Empty: today. Only asked of a quarter under way.
  const [firstDay, setFirstDay] = useState('');
  // `null` until touched, so the plan's own answer shows through.
  const [mondays, setMondays] = useState<boolean | null>(null);
  const useMondays = mondays ?? planUseMondays;
  const groupingName = useId();
  const templates = useGroupTemplates(open);
  const usable = useMemo(() => (templates.data ?? []).filter((template) => !template.archivedAt), [templates.data]);
  // `undefined` until touched, so the plan's own grouping shows through -- unless its template has since been archived.
  const [grouping, setGrouping] = useState<string | null | undefined>(undefined);
  const chosenGrouping = grouping === undefined ? (groupTemplate && !groupTemplate.archivedAt ? groupTemplate.id : null) : grouping;
  const chosenTemplate = usable.find((template) => template.id === chosenGrouping) ?? null;
  // `null` until touched, so the plan's own dates show through; another template's groups have none.
  const [dates, setDates] = useState<readonly GroupDate[] | null>(null);
  const planDates = chosenTemplate && chosenTemplate.id === groupTemplate?.id ? planGroupDates : NO_DATES;
  const chosenDates = dates ?? planDates;

  const listed = useMemo(() => technicians.data ?? [], [technicians.data]);
  const initial = useMemo(() => {
    const fromPlan = chosen.filter((id) => listed.some((technician) => technician.id === id));
    return new Set(fromPlan.length ? fromPlan : listed.filter((technician) => technician.crewOrder !== null).map((technician) => technician.id));
  }, [chosen, listed]);
  const selected = picked ?? initial;
  const planStart = startsOn ?? quarterFirstDay(quarter);
  // Under way, its start is history: see the fieldset below.
  const chosenStart = underWay ? planStart : (start ?? planStart);

  const reset = () => {
    setPicked(null);
    setStart(null);
    setUnassigned(null);
    setStopsPerDay(null);
    setSkipped(new Set());
    setGrouping(undefined);
    setDates(null);
    setFirstDay('');
    setMondays(null);
  };
  const close = (next: boolean) => {
    if (!next) reset();
    onOpenChange(next);
  };
  const toggle = (technicianId: string, on: boolean) => {
    const next = new Set(selected);
    if (on) next.add(technicianId);
    else next.delete(technicianId);
    setPicked(next);
  };
  const build = () => {
    onBuild({
      // In the list's order -- the crew's, then by name -- which is the order the zones go round.
      // Nobody, for a quarter sent out to nobody: the server sizes its days for the crew.
      technicianIds: sendUnassigned
        ? []
        : listed.filter((technician) => selected.has(technician.id)).map((technician) => technician.id),
      startsOn: chosenStart,
      jobberUnassigned: sendUnassigned,
      // From a template the template sets each day, and the question was not asked.
      stopsPerDay: chosenTemplate ? null : stopsPerDay,
      // A template has its properties already, zone by zone (2026-10-02): no zone is left out of it.
      excludedZones: chosenTemplate ? [] : [...skipped].sort(),
      groupTemplateId: chosenGrouping,
      ...(underWay && firstDay ? { firstDay } : {}),
      useMondays,
      ...(chosenTemplate && !groupPlan.loading && !groupPlan.failed && (chosenDates.length || planDates.length)
        ? { groupDates: groupPlan.standing }
        : {}),
    });
    reset();
  };
  const count = listed.filter((technician) => selected.has(technician.id)).length;
  /** How many days a quarter sent out to nobody runs at once: the benefit-package crew's. */
  const crewSize = listed.filter((technician) => technician.crewOrder !== null).length;
  const goingOut = useMemo(
    () => listed.filter((technician) => (sendUnassigned ? technician.crewOrder !== null : selected.has(technician.id))).map(({ id }) => id),
    [listed, sendUnassigned, selected],
  );
  /**
   * Roughly when the quarter is done from the day asked: one group a day for
   * each person -- or each day group, sent out to nobody -- on the visit days
   * from it (weekdays, less holidays and the Mondays kept for reschedules). A
   * template's own groups, or the plan's visits at the size chosen; under way,
   * only a template says how many are left. Rough, because a day already holding
   * booked visits, and a move-out day, change it; the build places them exactly.
   */
  const from = underWay ? firstDay || today : chosenStart > today ? chosenStart : today;
  const perDay = sendUnassigned ? crewSize : count;
  const groupPlan = useGroupDates({
    planId,
    template: open ? chosenTemplate : null,
    chosen: chosenDates,
    quarter,
    closedDays,
    startsOn: chosenStart,
    from,
    useMondays,
    crew: goingOut,
    planDays,
    planStops,
  });
  const bookedMoves = useMemo(() => bookedMoveDates(planDays), [planDays]);
  const groups = chosenTemplate
    ? // The ones still to lay out, once they are read: under way, most are booked.
      { count: groupPlan.loading || groupPlan.failed ? chosenTemplate.groupCount : groupPlan.groups.length, words: 'groups' }
    : !underWay && visitCount
      ? { count: Math.ceil(visitCount / stopsPerDay), words: `days of ${stopsPerDay} visits` }
      : null;
  const visitDays = useMemo(
    () => visitDaysFrom(quarter, closedDays, chosenStart, useMondays).filter((date) => date >= from),
    [quarter, closedDays, chosenStart, from, useMondays],
  );
  const needed = groups && perDay > 0 ? Math.ceil(groups.count / perDay) : 0;
  const first = visitDays[0];
  const last = visitDays[needed - 1];
  const latestStart =
    !underWay && needed > 0 && !last ? latestStartFor(needed, { quarter, closedDays, useMondays, from: today }) : null;
  const reach =
    groups && needed > 0 ? (
      <div className="grid justify-items-start gap-2">
        <p className="text-sm" role="status">
          {first && last
            ? `${groups.count.toLocaleString()} ${groups.words}, ${perDay} a day: about ${formatShortDay(first)} – ${formatShortDay(last)} (${needed.toLocaleString()} working ${needed === 1 ? 'day' : 'days'}${useMondays ? ', Mondays included' : '; Mondays are kept for reschedules'}).`
            : `${groups.count.toLocaleString()} ${groups.words} at ${perDay} a day need ${needed.toLocaleString()} working days, and the quarter has ${visitDays.length.toLocaleString()} left from ${formatShortDay(from)}.${underWay ? '' : ' The rest would have no day.'}`}
          {sendUnassigned ? '' : perDay === 1 ? ' Tick more technicians for more groups a day.' : ''}
        </p>
        {latestStart ? (
          <Button onClick={() => setStart(latestStart)} size="sm" type="button" variant="outline">
            Start {formatShortDay(latestStart)}
          </Button>
        ) : null}
      </div>
    ) : null;

  return (
    <Dialog onOpenChange={close} open={open}>
      {/* Room for five days across when there is a calendar in it. */}
      <DialogContent className={chosenTemplate ? 'sm:max-w-2xl' : 'sm:max-w-md'}>
        <DialogHeader>
          <DialogTitle>{rebuild ? `Rebuild ${label}` : `Build the ${label} plan`}</DialogTitle>
          <DialogDescription>
            {chosenTemplate
              ? `Each day is one of the groups of “${chosenTemplate.name}”. Choose who goes out and when the quarter starts.`
              : 'Choose who goes out and when the quarter starts. The visits are grouped into days of 9 for the least driving — a 10th where it is within 5 minutes of the day — and never more than 20 minutes from one property to the next.'}
          </DialogDescription>
        </DialogHeader>

        {/* First, because it decides whether anyone is chosen at all (the office,
            2026-09-29: "I already clicked that unassigned ... but still needs to
            select a technician?"). Sent out to nobody, nobody has the visits --
            not on a phone and not in Jobber -- until the office hands them out in
            Jobber, and the sync gives each to whoever it names. */}
        <fieldset className="grid min-w-0 gap-2">
          <legend className="mb-2 text-sm font-medium">Who gets the visits</legend>
          <label className="hover:bg-accent/60 flex cursor-pointer items-start gap-3 rounded-lg border px-3 py-2">
            <Checkbox
              checked={sendUnassigned}
              className="mt-0.5"
              onCheckedChange={(checked) => setUnassigned(checked === true)}
            />
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-medium">Send the visits out unassigned</span>
              <span className="text-muted-foreground block text-xs">
                Nobody gets them &mdash; not on a phone, and not in Jobber, where they arrive in the
                Unassigned list. Whoever you hand a visit to in Jobber gets it on their phone at the next
                sync.
              </span>
            </span>
          </label>
          <FieldDescription>
            {sendUnassigned
              ? 'Rebuilding later will not put a name on a visit, here or in Jobber.'
              : 'Each visit goes to whoever its day belongs to, on their phone and in Jobber where Jobber knows them.'}
          </FieldDescription>
        </fieldset>

        {/* The office's own grouping (2026-09-30): a template made in the Group
            maker, whose groups are the days. The planner's own stays the
            default, so a quarter is grouped the old way unless somebody chooses.
            Second, because like "unassigned" it decides what else is asked: a
            template sets each day, so the day size is not (2026-10-01). */}
        <fieldset className="grid min-w-0 gap-2">
          <legend className="mb-2 text-sm font-medium">Grouping</legend>
          <div className="grid gap-2">
            {[
              { id: null, title: 'The planner’s own grouping', detail: 'Days of the size you choose, grouped for the least driving.' },
              ...usable.map((template) => ({
                id: template.id as string | null,
                title: `${template.name}${template.isActive ? ' · active' : ''}`,
                detail: `${template.groupCount.toLocaleString()} groups · ${template.propertyCount.toLocaleString()} properties · saved ${formatRelative(template.updatedAt)}`,
              })),
            ].map((option) => (
              <label
                className={cn(
                  'hover:bg-accent/60 grid cursor-pointer gap-0.5 rounded-lg border px-3 py-2',
                  option.id === chosenGrouping && 'border-ring bg-accent',
                )}
                key={option.id ?? 'planner'}
              >
                <span className="flex items-center gap-2">
                  <input
                    checked={option.id === chosenGrouping}
                    className="accent-primary"
                    name={groupingName}
                    onChange={() => {
                      setGrouping(option.id);
                      setDates(null);
                    }}
                    type="radio"
                    value={option.id ?? ''}
                  />
                  <span className="text-sm font-medium">{option.title}</span>
                </span>
                <span className="text-muted-foreground text-xs">{option.detail}</span>
              </label>
            ))}
            {templates.isLoading ? <Skeleton className="h-12 w-full rounded-lg" /> : null}
          </div>
          <FieldDescription>
            {chosenTemplate
              ? 'Each of its groups is a day, as drawn in the Group maker. A property new since it was saved joins the nearest group still under its target; where there is a day’s worth they make days of 9 of their own.'
              : 'Groupings made in the Group maker are listed here to build from.'}
          </FieldDescription>
          {groupTemplate?.archivedAt ? (
            <p className="text-warning text-xs">
              This quarter was built from &ldquo;{groupTemplate.name}&rdquo;, which has since been archived.
            </p>
          ) : null}
          {chosenTemplate &&
          groupTemplate?.id === chosenTemplate.id &&
          groupTemplateRevision !== null &&
          chosenTemplate.revision > groupTemplateRevision ? (
            <p className="text-muted-foreground text-xs">
              &ldquo;{chosenTemplate.name}&rdquo; has been saved since this quarter was built: rebuilding uses its
              groups as they are now.
            </p>
          ) : null}
        </fieldset>

        {/* A quarter under way is scheduled from the day the office chooses
            (2026-10-15: "I should be able to schedule it starting from the date
            I want"), not from a start fifteen days either side of the quarter. */}
        {underWay ? (
          <fieldset className="grid min-w-0 gap-2">
            <legend className="mb-2 text-sm font-medium">Schedule from</legend>
            <DatePicker
              aria-label="First day for the visits without one"
              max={startRange.latest}
              min={today}
              onChange={setFirstDay}
              placeholder={`Today, ${formatShortDay(today)}`}
              value={firstDay}
            />
            <FieldDescription>
              The visits without a day &mdash; unscheduled, or never placed &mdash; go on days from{' '}
              {formatShortDay(from)} on. Booked visits keep their days
              {firstDay && firstDay > today ? ', and the days before it keep what they hold' : ''}. Then &ldquo;Publish
              the rest&rdquo; books them, in Jobber on the visits already waiting there.
            </FieldDescription>
            {reach}
          </fieldset>
        ) : null}

        <label className="hover:bg-accent/60 flex cursor-pointer items-start gap-3 rounded-lg border px-3 py-2">
          <Checkbox
            checked={useMondays}
            className="mt-0.5"
            onCheckedChange={(checked) => setMondays(checked === true)}
          />
          <span className="min-w-0 flex-1">
            <span className="block text-sm font-medium">Visit on Mondays too</span>
            <span className="text-muted-foreground block text-xs">
              {useMondays
                ? 'Every Monday is a visit day like the rest of the week.'
                : 'Mondays from the second week are kept free for rescheduled visits.'}{' '}
              Kept for the next rebuild.
            </span>
          </span>
        </label>

        <fieldset className="grid min-w-0 gap-2">
          <legend className="mb-2 text-sm font-medium">Technicians</legend>
          {sendUnassigned ? (
            <p className="text-muted-foreground text-sm">
              Nobody to choose: the visits go out unassigned. The quarter is planned in{' '}
              {crewSize > 0 ? crewSize : 'the'} day group{crewSize === 1 ? '' : 's'} at a time, the size of the
              benefit-package crew, and each day starts at its own first visit.
            </p>
          ) : technicians.isLoading ? (
            <Skeleton className="h-32 w-full rounded-lg" />
          ) : listed.length === 0 ? (
            <p className="text-muted-foreground text-sm">No active technicians to send out.</p>
          ) : (
            <ul className="divide-border max-h-64 divide-y overflow-y-auto rounded-lg border">
              {listed.map((technician) => (
                <li key={technician.id}>
                  <label className="hover:bg-accent/60 flex cursor-pointer items-center gap-3 px-3 py-2">
                    <Checkbox
                      checked={selected.has(technician.id)}
                      onCheckedChange={(checked) => toggle(technician.id, checked === true)}
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium">{technician.displayName}</span>
                      <span className="text-muted-foreground block text-xs">
                        {technician.crewOrder === null ? 'Not on the benefit-package crew' : 'Benefit-package crew'}
                      </span>
                    </span>
                  </label>
                </li>
              ))}
            </ul>
          )}
          {sendUnassigned ? null : (
            <p className="text-muted-foreground text-xs">
              {count} chosen.{' '}
              {chosenTemplate
                ? 'The groups go out by number from the first day, one for each technician a day.'
                : 'Each works every day until the month’s visits are done, in a zone of their own each day, moving one zone on each day.'}
            </p>
          )}
        </fieldset>

        {/* Not for a quarter under way: its start is history, and moving it
            would renumber the weeks and months of the days already visited. The
            plan's own start is sent unchanged. */}
        {underWay ? null : (
        <fieldset className="grid min-w-0 gap-2">
          <legend className="mb-2 text-sm font-medium">Start</legend>
          <DatePicker
            aria-label="First visit day"
            max={startRange.latest}
            min={startRange.earliest > today ? startRange.earliest : today}
            // Cleared, it is the plan's own again: a quarter always starts on some day.
            onChange={(date) => setStart(date || null)}
            value={chosenStart}
          />
          <div className="flex flex-wrap gap-2">
            {shortcuts.map((shortcut) => (
              <Button
                aria-pressed={shortcut.date === chosenStart}
                className={cn(shortcut.date === chosenStart && 'border-ring bg-accent')}
                key={shortcut.date}
                onClick={() => setStart(shortcut.date)}
                size="sm"
                type="button"
                variant="outline"
              >
                {shortcut.label} · {formatShortDay(shortcut.date)}
              </Button>
            ))}
          </div>
          <FieldDescription>
            {[
              chosenStart < today
                ? 'Days already gone are skipped.'
                : `No visit is planned before ${formatShortDay(chosenStart)}.`,
              chosenStart < quarterFirstDay(quarter) ? 'Days before the quarter take its first month’s visits.' : null,
              rebuild && chosenStart > planStart ? 'A visit placed by hand on an earlier day is laid out again.' : null,
            ]
              .filter(Boolean)
              .join(' ')}
          </FieldDescription>
          {reach}
        </fieldset>
        )}

        {/* No "Lay published visits out again" here. A rebuild posts to
            /quarters, which never moved a published visit -- the box did
            nothing (2026-09-30). Moving one sends Jobber a visit edit, which
            production has never sent, so that is tried on one visit through
            POST quarters/:planId/route before it is offered for a quarter.

            Not asked from a template, which sets each day itself (the office,
            2026-10-01: "it still asks us how many visits a day even though I
            selected my TBP group template"). */}
        {chosenTemplate ? null : (
          <fieldset className="grid min-w-0 gap-2">
            <legend className="mb-2 text-sm font-medium">Visits a day</legend>
            <div className="grid gap-2 sm:grid-cols-3">
              {DAY_SIZES.map((size) => (
                <label
                  className={cn(
                    'hover:bg-accent/60 grid cursor-pointer gap-0.5 rounded-lg border px-3 py-2',
                    size === stopsPerDay && 'border-ring bg-accent',
                  )}
                  key={size}
                >
                  <span className="flex items-center gap-2">
                    <input
                      checked={size === stopsPerDay}
                      className="accent-primary"
                      name={daySizeName}
                      onChange={() => setStopsPerDay(size)}
                      type="radio"
                      value={size}
                    />
                    <span className="text-sm font-medium">{size} a day</span>
                  </span>
                  <span className="text-muted-foreground text-xs">
                    {size === 9
                      ? 'the planner’s own default'
                      : size === 10
                        ? 'fills the day, about 5½ hours'
                        : 'only where the day is mostly HVAC'}
                  </span>
                </label>
              ))}
            </div>
            <FieldDescription>
              A day is filled to this where the driving allows it — never more than 20 minutes from one property to the
              next, so a thin patch still makes a short day.
            </FieldDescription>
          </fieldset>
        )}

        {/* Not asked with a template: its groups already say which properties, and which zones, a quarter has. */}
        {chosenTemplate ? null : (
        <fieldset className="grid min-w-0 gap-2">
          <legend className="mb-2 text-sm font-medium">Zones</legend>
          <div className="flex flex-wrap gap-2">
            {PLAN_ZONES.map((zone) => {
              const on = !skipped.has(zone);
              return (
                <label
                  className={cn(
                    'hover:bg-accent/60 flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2',
                    on ? 'border-ring bg-accent' : 'text-muted-foreground',
                  )}
                  key={zone}
                >
                  <Checkbox
                    checked={on}
                    onCheckedChange={(checked) => {
                      const next = new Set(skipped);
                      if (checked === true) next.delete(zone);
                      else next.add(zone);
                      setSkipped(next);
                    }}
                  />
                  <span className="text-sm font-medium">Zone {zone}</span>
                </label>
              );
            })}
          </div>
          <FieldDescription>
            A zone left out is held back and said so, not dropped &mdash; its visits wait for the
            office to arrange them.
          </FieldDescription>
        </fieldset>
        )}

        {/* The office, 2026-12-24: "make a calendar on the rebuild where we can
            manually click the dates for the groups too if we have to". Last,
            because who goes out, the start and the Mondays decide what it shows. */}
        {chosenTemplate ? (
          <fieldset className="grid min-w-0 gap-2">
            <legend className="mb-2 text-sm font-medium">Group dates</legend>
            <PlanGroupDates
              bookedMoves={bookedMoves}
              chosen={chosenDates}
              from={from}
              onChange={setDates}
              people={goingOut.length}
              plan={groupPlan}
              quarter={quarter}
              startsOn={chosenStart}
            />
          </fieldset>
        ) : null}

        <DialogFooter>
          <Button onClick={() => close(false)} type="button" variant="outline">
            Cancel
          </Button>
          <Button
            // Not before the groups are read: a date just chosen would be left out.
            disabled={pending || technicians.isLoading || (!sendUnassigned && count === 0) || (chosenDates.length > 0 && groupPlan.loading)}
            onClick={build}
            type="button"
          >
            {pending ? <Spinner /> : null}
            {rebuild ? 'Rebuild' : 'Build'}{' '}
            {sendUnassigned ? 'unassigned' : `for ${count} ${count === 1 ? 'technician' : 'technicians'}`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
