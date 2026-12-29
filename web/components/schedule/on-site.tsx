'use client';

import type { JobberDayRow } from '@texasrenters/shared';
import { MapPinCheckIcon } from 'lucide-react';
import { createContext, useContext, useMemo, type ReactNode } from 'react';

import { usePermissions } from '@/lib/auth';
import { businessToday } from '@/lib/clock';
import { onSiteIndex, onSiteOf, onSiteSpan, onSiteWords, type OnSiteIndex } from '@/lib/schedule-on-site';
import { firstName } from '@/lib/technician-status';
import { useTimesheet } from '@/lib/timesheet-queries';
import { cn } from '@/lib/utils';

/**
 * The location timer on the Schedule (2026-12-29): when the technician was at
 * a visit's property, from the timesheet the timer already writes.
 *
 * One read of this app's own timesheet for a day, shared by every card and
 * popup of that day: asked again each minute for today, as the Timesheet page
 * asks, and once for an earlier day. A day that has not come is never asked
 * for. No provider is asked anything.
 */
function useOnSiteDay(date: string): { index: OnSiteIndex; today: boolean } {
  const { has } = usePermissions();
  const today = businessToday();
  const timesheet = useTimesheet(date, undefined, has('inspections:read') && date <= today);
  const index = useMemo(() => onSiteIndex(timesheet.data), [timesheet.data]);
  return { index, today: date === today };
}

const OnSiteDayContext = createContext<{ index: OnSiteIndex; today: boolean } | null>(null);

/** Round the Day view: its cards say when their technician was on site. */
export function OnSiteDay({ date, children }: { date: string; children: ReactNode }) {
  const day = useOnSiteDay(date);
  return <OnSiteDayContext.Provider value={day}>{children}</OnSiteDayContext.Provider>;
}

/** The stay under a card's name, on the Day view. Nothing anywhere else, or for a visit nobody went to. */
export function OnSiteCardLine({ row, className }: { row: JobberDayRow; className?: string }) {
  const day = useContext(OnSiteDayContext);
  const stay = day ? onSiteOf(row, day.index)[0] : undefined;
  if (!day || !stay) return null;
  return (
    <span className={cn('block text-[10.5px] leading-tight font-normal', className)} data-on-site>
      {onSiteSpan(stay, day.today)}
    </span>
  );
}

/** The same at the foot of a visit's popup, in every view, with how long; a line a person when there are two. */
export function OnSitePopupLine({ row, date }: { row: JobberDayRow; date: string }) {
  const day = useOnSiteDay(date);
  const stays = onSiteOf(row, day.index);
  if (!stays.length) return null;
  return (
    <div className="text-muted-foreground flex shrink-0 items-start gap-2 border-t px-3 py-2 text-xs" data-on-site>
      <MapPinCheckIcon aria-hidden className="mt-px size-3.5 shrink-0" />
      <p className="min-w-0 space-y-0.5" title="From the technician's location, as on the Timesheet">
        {stays.map((stay) => (
          <span className="block" key={stay.key}>
            {stays.length > 1 ? `${firstName(stay.technician)}: ` : ''}
            {onSiteWords(stay, day.today)}
          </span>
        ))}
      </p>
    </div>
  );
}
