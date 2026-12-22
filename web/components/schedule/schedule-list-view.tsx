'use client';

import type { JobberDayRow } from '@texasrenters/shared';

import { businessTimeOfDay } from '@/lib/clock';
import { formatScheduledDate } from '@/lib/format';
import { counts, sortVisits, STATUS_GROUPS, statusGroup, visitName, visitStart, weekdayOf } from '@/lib/schedule-calendar';
import { cn } from '@/lib/utils';

import { CalendarVisit } from './calendar-visit';

/**
 * Jobber's List view (the office, 2026-12-22, of what the Schedule lacked
 * beside Jobber: "okay do it make sure it is done"): the week's visits down
 * the page, a day at a time -- when, what, who and where it stands -- for
 * reading a week without a grid.
 *
 * The same days the Week view reads, in the same order the calendar reads a
 * day in, so nothing more is asked of the server. A visit is the card every
 * other view draws: pressed, it opens the same popup, with Find a time, Edit
 * and Details. A day with nothing on it is left out, as Jobber leaves it out.
 */

const STATUS_LABEL = new Map<string, string>(STATUS_GROUPS.map((group) => [group.value, group.label]));

export function ListView({
  days,
  shownOn,
  nameOf,
  today,
  onOpenDayView,
}: {
  days: readonly string[];
  shownOn: (date: string) => JobberDayRow[];
  nameOf: (row: JobberDayRow) => string | null;
  today: string;
  /** A day's heading opens it as a day. */
  onOpenDayView: (date: string) => void;
}) {
  const listed = days
    .map((date) => ({ date, rows: sortVisits(shownOn(date), visitName) }))
    .filter((day) => day.rows.length > 0);
  if (!listed.length)
    return (
      <p className="bg-card text-muted-foreground rounded-xl border px-4 py-10 text-center text-sm" role="status">
        Nothing on the Schedule this week.
      </p>
    );
  return (
    <div className="bg-card overflow-hidden rounded-xl border">
      {listed.map(({ date, rows }) => {
        const working = rows.filter(counts).length;
        return (
          <section aria-label={`${weekdayOf(date)}, ${formatScheduledDate(date)}`} className="border-b last:border-b-0" key={date}>
            <header className="bg-muted/40 flex items-center gap-2 border-b px-4 py-2">
              <button
                className="text-heading text-sm font-semibold hover:underline"
                onClick={() => onOpenDayView(date)}
                title="Open this day"
                type="button"
              >
                {weekdayOf(date)}, {formatScheduledDate(date)}
              </button>
              {date === today ? <span className="text-muted-foreground text-xs">· Today</span> : null}
              <span className="text-muted-foreground ml-auto text-xs tabular-nums">
                {working} {working === 1 ? 'visit' : 'visits'}
              </span>
            </header>
            <ul className="divide-y">
              {rows.map((row) => {
                const group = statusGroup(row);
                return (
                  <li className="grid grid-cols-[4.5rem_minmax(0,1fr)_6.5rem] items-center gap-3 px-4 py-1.5" key={row.key}>
                    <span className="text-muted-foreground text-xs tabular-nums">{businessTimeOfDay(visitStart(row)) ?? 'Anytime'}</span>
                    <CalendarVisit date={date} person={nameOf(row)} row={row} showPerson />
                    <span
                      className={cn(
                        'text-right text-xs',
                        group === 'done' ? 'text-success' : group === 'cancelled' ? 'text-muted-foreground line-through' : 'text-muted-foreground',
                      )}
                    >
                      {STATUS_LABEL.get(group) ?? ''}
                    </span>
                  </li>
                );
              })}
            </ul>
          </section>
        );
      })}
    </div>
  );
}
