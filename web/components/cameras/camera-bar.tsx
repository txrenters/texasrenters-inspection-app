'use client';

import { minutesInto, type Span } from '@/lib/cameras';
import { cn } from '@/lib/utils';

/**
 * A technician's day drawn along one line (the approved canvas, 2026-12-30):
 * on shift, the recordings under it, and the hatching the timesheet already
 * uses for a silence. The words beside every bar say the same, so no colour
 * is the only one to say anything.
 */

export const SHIFT_FILL = 'bg-[#2c9385] dark:bg-[#4fb8ab]';
export const TIMESHEET_FILL = 'bg-[#4f8fd0] dark:bg-[#8ec5f7]';
export const RECORDING_FILL = 'bg-[#c0392b]';
const RECORDING_IN_SHIFT = 'bg-[#8f1d14]';
const SILENT_FILL = 'bg-[repeating-linear-gradient(135deg,#7a8b91_0_3px,#33505b_3px_7px)]';

export interface BarWindow {
  /** Hours of the Texas day. */
  from: number;
  to: number;
}

export function DayBar({
  date,
  window: { from, to },
  shifts,
  recordings = [],
  silent,
  now,
  label,
  thin = false,
  fill = SHIFT_FILL,
}: {
  date: string;
  window: BarWindow;
  shifts: readonly Span[];
  recordings?: readonly Span[];
  silent?: Span | null;
  now?: string | null;
  label: string;
  thin?: boolean;
  fill?: string;
}) {
  const at = (instant: string) => Math.max(0, Math.min(100, ((minutesInto(date, instant) / 60 - from) / (to - from)) * 100));
  const place = (span: Span) => ({ left: `${at(span.from)}%`, width: `${Math.max(0.4, at(span.to) - at(span.from))}%` });
  return (
    <div aria-label={label} className={cn('bg-muted relative overflow-hidden rounded-[5px] dark:bg-black/30', thin ? 'h-3.5' : 'h-[26px]')} role="img">
      {shifts.map((span) => (
        <span className={cn('absolute inset-y-0 rounded-[3px]', fill)} key={span.from} style={place(span)} />
      ))}
      {silent ? <span className={cn('absolute inset-y-0', SILENT_FILL)} style={place(silent)} /> : null}
      {recordings.map((span) => (
        <span className={cn('absolute bottom-1 h-2 rounded-[2px]', RECORDING_IN_SHIFT)} key={span.from} style={place(span)} />
      ))}
      {now ? <span className="bg-foreground absolute inset-y-0 w-0.5" style={{ left: `${at(now)}%` }} /> : null}
    </div>
  );
}

/** "7 AM  9  11  1 PM  3  5", over a column of bars. */
export function DayAxis({ window: { from, to } }: { window: BarWindow }) {
  const step = to - from > 16 ? 3 : 2;
  const hours = Array.from({ length: Math.ceil((to - from) / step) }, (_, index) => from + index * step);
  let half = '';
  return (
    <div aria-hidden className="relative h-4 min-w-48 text-[11px] font-medium">
      {hours.map((hour) => {
        const now = hour % 24 < 12 ? 'AM' : 'PM';
        const says = now !== half;
        half = now;
        return (
          <span className="absolute whitespace-nowrap" key={hour} style={{ left: `${((hour - from) / (to - from)) * 100}%` }}>
            {hour % 12 || 12}
            {says ? ` ${now}` : ''}
          </span>
        );
      })}
    </div>
  );
}

function KeyItem({ children, swatch }: { children: string; swatch: string }) {
  return (
    <span className="inline-flex items-center gap-2">
      <span aria-hidden className={cn('h-3 w-[18px] rounded-[3px]', swatch)} />
      {children}
    </span>
  );
}

export function BarKey() {
  return (
    <div className="text-muted-foreground flex flex-wrap gap-x-4 gap-y-1.5 text-xs">
      <KeyItem swatch={SHIFT_FILL}>On shift</KeyItem>
      <span className="inline-flex items-center gap-2">
        <span aria-hidden className={cn('flex h-3 w-[18px] items-end overflow-hidden rounded-[3px]', SHIFT_FILL)}>
          <span className={cn('h-1.5 w-full rounded-[2px]', RECORDING_IN_SHIFT)} />
        </span>
        Recording
      </span>
      <KeyItem swatch={SILENT_FILL}>Camera silent</KeyItem>
    </div>
  );
}

export function TimesheetKey({ apart }: { apart: string }) {
  return (
    <div className="text-muted-foreground flex flex-wrap gap-x-4 gap-y-1.5 text-xs">
      <KeyItem swatch={SHIFT_FILL}>Camera shift</KeyItem>
      <KeyItem swatch={TIMESHEET_FILL}>Timesheet</KeyItem>
      <span className="text-warning">{apart}</span>
    </div>
  );
}
