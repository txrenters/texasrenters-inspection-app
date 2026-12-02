'use client';

import type { JobberDayComparison, JobberDayRow } from '@texasrenters/shared';
import { useQueries } from '@tanstack/react-query';
import { ChevronLeftIcon, ChevronRightIcon } from 'lucide-react';
import Link from 'next/link';
import { useMemo, useState, type ReactNode } from 'react';

import { DayFilter } from '@/components/day-filter';
import { JobberDayActions } from '@/components/jobber-day-actions';
import { PageHeader } from '@/components/page-header';
import { Panel, PanelRow } from '@/components/panel';
import { ScheduleCalendar } from '@/components/schedule/schedule-calendar';
import { ErrorState } from '@/components/states';
import { Button } from '@/components/ui/button';
import { SegmentedControl } from '@/components/ui/segmented';
import { Skeleton } from '@/components/ui/skeleton';
import { businessTimeOfDay, businessToday, shiftDay } from '@/lib/clock';
import { formatRelative, formatScheduledDate } from '@/lib/format';
import { JOBBER_DAY_LABEL, TYPE_MARK, isOneSided, jobberDayTone } from '@/lib/jobber-day';
import { PendingWorkOrderProvider } from '@/lib/pending-work-order';
import { jobberDayQuery, useInspection } from '@/lib/queries';
import { parseCalendarView } from '@/lib/schedule-calendar';
import { useScheduleMemory } from '@/lib/schedule-memory';
import { useUrlState } from '@/lib/url-state';
import { cn } from '@/lib/utils';

/**
 * The Schedule, two ways.
 *
 * - **Calendar** (2026-11-04): laid out as Jobber's, for an office that lives
 *   in Jobber -- Month, Week, and a Day with a column per technician
 *   (components/schedule). The default, in both shells since 2026-11-19.
 * - **Against Jobber** (console-development, 2026-10-09): the week by
 *   technician, every visit marked against Jobber, with the differences and
 *   their actions. One click away, and kept in the address once chosen.
 *
 * Both read the same day comparison, built from what the Jobber sync last
 * stored. The only things here that change Jobber are the actions beside a
 * difference, each confirmed first and sent through the integration's own
 * outbox; the calendar changes nothing.
 */

const MODES = [
  { value: 'calendar', label: 'Calendar' },
  { value: 'compare', label: 'Against Jobber' },
] as const;
type Mode = (typeof MODES)[number]['value'];

const isDay = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value);

export default function SchedulePage() {
  const today = businessToday();
  // No view and no map in the address is "as I left it" (2026-12-02); a link that names one is followed.
  const [state, setState] = useUrlState({ date: '', view: '', mode: '', map: '', wo: '' });
  const [memory, remember] = useScheduleMemory();
  // The work order "Create job" was pressed for on the Work orders page (2026-12-03): one read of it, by its id.
  const chosen = useInspection(state.wo);
  const pending = useMemo(
    () => ({ order: state.wo ? (chosen.data ?? null) : null, clear: () => setState({ wo: '' }) }),
    [state.wo, chosen.data, setState],
  );
  // Calendar first in both shells (the office, 2026-11-19); it was the
  // comparison in the classic console before that.
  const preferred: Mode = 'calendar';
  const mode: Mode = state.mode === 'calendar' || state.mode === 'compare' ? state.mode : preferred;

  const modeSwitch = (
    <SegmentedControl
      aria-label="Schedule"
      onChange={(next) => setState({ mode: next === preferred ? '' : next })}
      options={MODES}
      value={mode}
    />
  );

  if (mode === 'calendar')
    return (
      <PendingWorkOrderProvider value={pending}>
        {state.wo ? (
          <div
            className="border-primary/40 bg-primary/5 mb-3 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md border px-3 py-2 text-sm"
            role="status"
          >
            {chosen.isError ? (
              <span className="text-destructive">That work order could not be read.</span>
            ) : !chosen.data ? (
              <span className="text-muted-foreground">Reading the work order…</span>
            ) : (
              <span>
                <span className="font-semibold">
                  Creating a job for work order {chosen.data.workOrderNumber ? `#${chosen.data.workOrderNumber}` : ''}
                  {chosen.data.propertywareBuilding?.name ? ` · ${chosen.data.propertywareBuilding.name}` : ''}.
                </span>{' '}
                Go to the day you want, then click an empty space in a technician&apos;s column: the Job form opens filled in
                from it. Nothing is made until you press Save.
              </span>
            )}
            <Button className="ml-auto" onClick={pending.clear} size="sm" variant="outline">
              Cancel
            </Button>
          </div>
        ) : null}
      <ScheduleCalendar
        modeSwitch={modeSwitch}
        onChange={(next) => {
          // The view and the map are kept for next time; the day is not -- the Schedule opens on today.
          if (next.view !== undefined || next.map !== undefined)
            remember({ ...(next.view !== undefined ? { view: next.view } : {}), ...(next.map !== undefined ? { map: next.map } : {}) });
          setState({
            ...(next.anchor !== undefined ? { date: next.anchor === today ? '' : next.anchor } : {}),
            ...(next.view !== undefined ? { view: next.view } : {}),
            ...(next.map !== undefined ? { map: next.map ? '1' : '0' } : {}),
          });
        }}
        state={{
          anchor: isDay(state.date) ? state.date : today,
          view: state.view ? parseCalendarView(state.view) : (memory.view ?? 'week'),
          map: state.map === '1' || (state.map !== '0' && memory.map === true),
        }}
      />
      </PendingWorkOrderProvider>
    );

  return <JobberComparison modeSwitch={modeSwitch} setState={setState} state={state} />;
}

/**
 * The week by technician, every visit marked against Jobber
 * (console-development, 2026-10-09).
 */

const CHIPS_SHOWN = 4;

/** Monday of the week a `yyyy-MM-dd` falls in. Calendar arithmetic only; noon UTC is that date everywhere. */
function mondayOf(date: string) {
  const weekday = new Date(`${date}T12:00:00.000Z`).getUTCDay();
  return shiftDay(date, -((weekday + 6) % 7));
}

/** A `yyyy-MM-dd` is a date, so it is read in UTC: noon UTC is that date everywhere. */
const WEEKDAY = new Intl.DateTimeFormat('en-US', { weekday: 'short', timeZone: 'UTC' });
const weekdayOf = (date: string) => WEEKDAY.format(new Date(`${date}T12:00:00.000Z`));
/** "Mon 5": the grid's column heads, weekday first. */
const columnLabel = (date: string) => `${weekdayOf(date)} ${Number(date.slice(8, 10))}`;
/**
 * "Mon, Oct 5, 2026": a day as `formatScheduledDate` writes every scheduled day
 * in the console, with its weekday (console-development). The page had three
 * hand-rolled formats and a chip title that printed the raw `yyyy-MM-dd`.
 */
const dayName = (date: string) => `${weekdayOf(date)}, ${formatScheduledDate(date)}`;

const VIEWS = [
  { value: 'day', label: 'Day' },
  { value: 'week', label: 'Week' },
] as const;

/**
 * The words under a difference's name, only where they add to it: the two
 * times, the two days, the two people. "Cancelled here, open in Jobber" says
 * everything its own sentence would.
 */
const SAYS_MORE = new Set(['TIME_DIFFERS', 'DAY_DIFFERS', 'TECHNICIAN_DIFFERS', 'UNSEEN']);
const detailOf = (row: JobberDayRow) =>
  (SAYS_MORE.has(row.state) ? row.differences : row.differences.slice(1)).join(' · ');

function JobberComparison({
  modeSwitch,
  setState,
  state,
}: {
  modeSwitch: ReactNode;
  setState: (patch: { date?: string; view?: string }) => void;
  state: { date: string; view: string };
}) {
  const today = businessToday();
  const anchor = isDay(state.date) ? state.date : today;
  // A month, chosen on the calendar, reads here as its week.
  const week = state.view !== 'day';
  const monday = mondayOf(anchor);
  const allDays = useMemo(
    () => (week ? Array.from({ length: 7 }, (_, index) => shiftDay(monday, index)) : [anchor]),
    [week, monday, anchor],
  );

  const results = useQueries({ queries: allDays.map((date) => jobberDayQuery(date)) });
  const loading = results.some((result) => result.isLoading);
  const failed = results.find((result) => result.isError);
  const byDate = new Map(
    results
      .map((result) => result.data)
      .filter((data): data is JobberDayComparison => Boolean(data))
      .map((data) => [data.date, data]),
  );

  // Saturday and Sunday only when something is on them.
  const days = allDays.filter(
    (date, index) => !week || index < 5 || (byDate.get(date)?.rows.length ?? 0) > 0,
  );
  const syncedAt = [...byDate.values()].map((data) => data.syncedAt).find(Boolean) ?? null;

  const people = useMemo(() => {
    const totals = new Map<string, { id: string | null; name: string; total: number }>();
    for (const data of byDate.values())
      for (const person of data.technicians) {
        const key = person.technicianId ?? '';
        const entry = totals.get(key) ?? { id: person.technicianId, name: person.name, total: 0 };
        entry.total += person.here + person.inJobber;
        totals.set(key, entry);
      }
    return [...totals.values()].sort(
      (a, b) => Number(a.id === null) - Number(b.id === null) || b.total - a.total || a.name.localeCompare(b.name),
    );
  }, [byDate]);

  const differences = days.flatMap((date) =>
    (byDate.get(date)?.rows ?? []).filter((row) => row.state !== 'MATCHES').map((row) => ({ date, row })),
  );
  // Why a Jobber action is greyed out, said once where it can be read (console-development):
  // a `title` on a disabled button is never seen on a touch screen, nor by most who hover.
  const pushesOff = differences.some(({ date }) => byDate.get(date)?.pushesEnabled === false);
  // The Schedule's own switch for its buttons that send to Jobber, off until
  // one has been tried on a demo visit; the rows then offer only what reads
  // from Jobber.
  const actionsOff = differences.some(({ date }) => byDate.get(date)?.actionsEnabled === false);
  const otherWork = days.flatMap((date) => (byDate.get(date)?.otherWork ?? []).map((work) => ({ date, work })));

  const stepWeek = (direction: number) => setState({ date: shiftDay(anchor, direction * 7) });

  return (
    <>
      <PageHeader
        description={
          <span>
            Every visit beside Jobber, as of the last sync
            {syncedAt ? <span className="font-mono text-xs"> · synced {formatRelative(syncedAt)}</span> : null}.
            {/* The differences are under the whole grid: a way down to them from the top (console-development). */}
            {differences.length ? (
              <>
                {' '}
                <a className="text-foreground font-medium underline-offset-4 hover:underline" href="#schedule-differences">
                  {differences.length.toLocaleString()} {differences.length === 1 ? 'difference' : 'differences'}{' '}
                  <span aria-hidden>↓</span>
                </a>
              </>
            ) : null}
          </span>
        }
        actions={modeSwitch}
        title="Schedule"
      />

      <div className="mb-4 flex flex-wrap items-center gap-2">
        {week ? (
          // A week at a time, in DayFilter's buttons (console-development): DayFilter itself steps days.
          <div aria-label="Week" className="flex flex-wrap items-center gap-1" role="group">
            <Button aria-label="Previous week" onClick={() => stepWeek(-1)} size="icon" variant="outline">
              <ChevronLeftIcon />
            </Button>
            <span className="bg-card inline-flex h-9 items-center rounded-md border px-3 font-mono text-xs whitespace-nowrap tabular-nums">
              {formatScheduledDate(days[0])} – {formatScheduledDate(days.at(-1))}
            </span>
            <Button aria-label="Next week" onClick={() => stepWeek(1)} size="icon" variant="outline">
              <ChevronRightIcon />
            </Button>
            <Button onClick={() => setState({ date: '' })} size="sm" variant="secondary">
              Today
            </Button>
          </div>
        ) : (
          // One day: the console's own day stepper, with its picker (console-development).
          <DayFilter
            allowAllDates={false}
            label="Day"
            onChange={(day) => setState({ date: day && day !== today ? day : '' })}
            value={anchor}
          />
        )}
        {/* The console's one toggle shape (console-development). */}
        <SegmentedControl aria-label="View" onChange={(view) => setState({ view })} options={VIEWS} value={week ? 'week' : 'day'} />
        <div className="text-muted-foreground ml-auto flex flex-wrap items-center gap-4 text-xs">
          <span className="flex items-center gap-1.5">
            <span className="bg-card inline-block h-2.5 w-3.5 rounded-sm border" /> Matches Jobber
          </span>
          <span className="flex items-center gap-1.5">
            <span className="bg-card border-l-warning inline-block h-2.5 w-3.5 rounded-sm border border-l-2" /> Differs
          </span>
          <span className="flex items-center gap-1.5">
            <span className="border-warning inline-block h-2.5 w-3.5 rounded-sm border border-dashed" /> Only on one side
          </span>
        </div>
      </div>

      {failed ? (
        <ErrorState error={failed.error} retry={() => results.forEach((result) => void result.refetch())} />
      ) : loading && !byDate.size ? (
        <Skeleton className="h-80 rounded-xl" />
      ) : !people.length ? (
        <Panel title={week ? 'This week' : 'This day'}>
          <p className="text-muted-foreground px-4 py-6 text-sm">Nothing is booked here or in Jobber.</p>
        </Panel>
      ) : (
        <div className="bg-card overflow-x-auto rounded-xl border">
          {/* The names column is narrower on a phone, where it stays in view
              while the days scroll and 200px of it left a day 140px. */}
          <div className={cn('[--name-col:128px] sm:[--name-col:200px]', week && 'min-w-[1040px]')}>
            <div
              className="bg-muted/60 grid border-b"
              style={{ gridTemplateColumns: `var(--name-col) repeat(${days.length}, minmax(0, 1fr))` }}
            >
              {/*
                The names stay put while the week scrolls sideways on a phone
                (console-development). Opaque, with the row's tint laid over the
                card, and a hairline on its right edge that sits on the next
                cell's own border until the days slide under it.
              */}
              <span className="bg-card sticky left-0 z-10 shadow-[1px_0_0_0_var(--color-border)]">
                <span className="bg-muted/60 text-muted-foreground block h-full px-3 py-2.5 font-mono sm:px-4 text-[10.5px] font-medium tracking-[0.08em] uppercase">
                  Technician
                </span>
              </span>
              {days.map((date) => {
                const data = byDate.get(date);
                const count = data?.rows.filter((row) => row.here && row.status !== 'CANCELLED').length ?? 0;
                return (
                  <span
                    className={cn(
                      'flex items-baseline gap-2 border-l px-3 py-2.5 font-mono text-[10.5px] font-medium tracking-[0.08em] uppercase',
                      date === today ? 'text-highlight' : 'text-muted-foreground',
                    )}
                    key={date}
                  >
                    {columnLabel(date)}
                    {date === today ? ' · Today' : ''}
                    <span className="text-muted-foreground font-normal normal-case">{count}</span>
                  </span>
                );
              })}
            </div>
            {people.map((person) => (
              <div
                className="grid border-b last:border-b-0"
                key={person.id ?? 'nobody'}
                style={{ gridTemplateColumns: `var(--name-col) repeat(${days.length}, minmax(0, 1fr))` }}
              >
                <div className="bg-card sticky left-0 z-10 px-3 py-3 shadow-[1px_0_0_0_var(--color-border)] sm:px-4">
                  <p className={cn('text-sm', person.id === null && 'text-warning')}>{person.name}</p>
                  <p className="text-muted-foreground font-mono text-[11px]">
                    {person.total} {person.total === 1 ? 'visit' : 'visits'}
                  </p>
                </div>
                {days.map((date) => (
                  <DayCell
                    date={date}
                    isToday={date === today}
                    key={date}
                    rows={(byDate.get(date)?.rows ?? []).filter((row) => row.technicianId === person.id)}
                  />
                ))}
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="mt-5 scroll-mt-20" id="schedule-differences">
        <Panel
          count={differences.length || undefined}
          countTone="warning"
          title={week ? 'Differences this week' : 'Differences this day'}
        >
          {actionsOff ? (
            <p className="text-muted-foreground border-b px-4 py-2 text-xs">
              Sending changes to Jobber from this page is not switched on yet — make the change in Jobber.
            </p>
          ) : pushesOff ? (
            <p className="text-muted-foreground border-b px-4 py-2 text-xs">
              Sending changes to Jobber is switched off — make the change in Jobber.
            </p>
          ) : null}
          {differences.length ? (
            <div className="divide-y">
              {differences.map(({ date, row }) => (
                <PanelRow
                  detail={
                    <>
                      {row.property}
                      {row.here?.technician || row.jobber?.technician
                        ? ` · ${row.here?.technician ?? row.jobber?.technician}`
                        : ''}
                      {` · ${dayName(date)}`}
                      {row.waitingToSend ? ' · our change is waiting to go to Jobber' : ''}
                    </>
                  }
                  key={`${date}:${row.key}`}
                  title={
                    <span>
                      {JOBBER_DAY_LABEL[row.state]}
                      {detailOf(row) ? <span className="text-muted-foreground"> · {detailOf(row)}</span> : null}
                      {row.importNote ? <span className="text-muted-foreground"> · {row.importNote}</span> : null}
                    </span>
                  }
                  tone={jobberDayTone(row.state) === 'destructive' ? 'destructive' : 'warning'}
                  trailing={
                    <div className="flex flex-wrap items-center justify-end gap-1.5">
                      <JobberDayActions
                        actionsEnabled={byDate.get(date)?.actionsEnabled ?? false}
                        pushesEnabled={byDate.get(date)?.pushesEnabled ?? false}
                        row={row}
                      />
                      {row.inspectionId ? (
                        <Button asChild className="h-7 px-2 text-xs" size="sm" variant="ghost">
                          <Link href={`/inspections/${row.inspectionId}`}>Open</Link>
                        </Button>
                      ) : null}
                    </div>
                  }
                />
              ))}
            </div>
          ) : (
            <p className="text-muted-foreground px-4 py-6 text-sm">
              {loading ? 'Comparing with Jobber…' : 'Everything here matches Jobber.'}
            </p>
          )}
        </Panel>
      </div>

      {otherWork.length ? (
        <Panel className="mt-5" count={otherWork.length} title="Also in Jobber, not inspections">
          <div className="divide-y">
            {otherWork.map(({ date, work }) => (
              <PanelRow
                detail={`${work.property}${work.technician ? ` · ${work.technician}` : ''} · ${dayName(date)} · ${work.reason}`}
                key={`${date}:${work.jobberVisitId}`}
                title={work.title ?? 'Untitled visit'}
                tone="muted"
              />
            ))}
          </div>
        </Panel>
      ) : null}
    </>
  );
}

function DayCell({ rows, date, isToday }: { rows: JobberDayRow[]; date: string; isToday: boolean }) {
  const [open, setOpen] = useState(false);
  const sorted = [...rows].sort((a, b) =>
    (a.here?.startAt ?? a.jobber?.startAt ?? '~').localeCompare(b.here?.startAt ?? b.jobber?.startAt ?? '~'),
  );
  const shown = open ? sorted : sorted.slice(0, CHIPS_SHOWN);
  return (
    <div className={cn('flex min-h-16 flex-col gap-1 border-l p-2', isToday && 'bg-highlight/[0.03]')}>
      {shown.map((row) => (
        <Chip date={date} key={row.key} row={row} />
      ))}
      {sorted.length > CHIPS_SHOWN ? (
        <button
          className="text-muted-foreground hover:text-foreground self-start px-2 text-[11px]"
          onClick={() => setOpen(!open)}
          type="button"
        >
          {open ? 'Show fewer' : `+${sorted.length - CHIPS_SHOWN} more`}
        </button>
      ) : null}
    </div>
  );
}

function Chip({ row, date }: { row: JobberDayRow; date: string }) {
  const tone = jobberDayTone(row.state);
  const time = businessTimeOfDay(row.here?.startAt ?? row.jobber?.startAt) ?? '—';
  const cancelled = row.status === 'CANCELLED';
  const body = (
    <>
      <span className="flex items-baseline gap-1.5 text-[11.5px]">
        <span className="text-muted-foreground font-mono text-[10.5px] whitespace-nowrap">{time.replace(' ', '')}</span>
        <span className={cn('min-w-0 truncate', cancelled && 'line-through')}>{row.property}</span>
        <span className="text-muted-foreground ml-auto font-mono text-[9.5px]">
          {row.inspectionType ? (TYPE_MARK[row.inspectionType] ?? '') : ''}
        </span>
      </span>
      {row.state !== 'MATCHES' ? (
        <span className={cn('truncate text-[10.5px]', tone === 'destructive' ? 'text-destructive' : 'text-warning')}>
          {row.differences[0]}
        </span>
      ) : row.status && row.status !== 'SCHEDULED' && row.status !== 'IN_PROGRESS' ? (
        <span className="text-muted-foreground text-[10.5px]">Done</span>
      ) : null}
    </>
  );
  const className = cn(
    'bg-background/40 hover:bg-accent flex min-w-0 flex-col gap-0.5 rounded-md border px-2 py-1.5 transition-colors',
    isOneSided(row.state) && 'border-warning/70 border-dashed',
    !isOneSided(row.state) && tone === 'warning' && 'border-l-warning border-l-2',
    tone === 'destructive' && 'border-l-destructive border-l-2',
    row.status && row.status !== 'SCHEDULED' && row.status !== 'IN_PROGRESS' && row.state === 'MATCHES' && 'opacity-60',
  );
  return row.inspectionId ? (
    <Link className={className} href={`/inspections/${row.inspectionId}`} title={`${row.property} · ${dayName(date)}`}>
      {body}
    </Link>
  ) : (
    <div className={className} title={row.importNote ?? row.property}>
      {body}
    </div>
  );
}
