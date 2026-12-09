import type { RowStatus } from '@/lib/technician-status';
import { cn } from '@/lib/utils';

/**
 * A technician's status as the technician map draws it everywhere: the same
 * dot in the filter, on the row and on the picked technician's panel, and the
 * same words (2026-12-09). The map's pins use the same colours.
 *
 * Shape as well as colour, so it reads without telling green from grey: a
 * filled dot is a position now, a hollow one is a position a few minutes
 * behind, a dashed one is an account nobody has signed in to.
 */

const CHIP: Record<RowStatus, string> = {
  LIVE_DRIVING: 'border-map-technician/50 bg-map-technician/15 text-foreground',
  LIVE_STILL: 'border-map-technician/50 bg-map-technician/15 text-foreground',
  LIVE_BEHIND: 'border-map-technician/50 text-foreground',
  APP_OPEN: 'border-warning/60 bg-warning/10 text-foreground',
  OFFLINE: 'border-border bg-muted text-muted-foreground',
  NEVER_SIGNED_IN: 'border-muted-foreground/60 text-muted-foreground border-dashed',
};

const DOT: Record<RowStatus, string> = {
  LIVE_DRIVING: 'bg-map-technician',
  LIVE_STILL: 'bg-map-technician',
  LIVE_BEHIND: 'border-map-technician border-2',
  APP_OPEN: 'bg-warning',
  OFFLINE: 'bg-map-technician-stale',
  NEVER_SIGNED_IN: 'border-muted-foreground/70 border border-dashed',
};

export function StatusDot({ status, className }: { status: RowStatus; className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={cn('block size-2.5 shrink-0 rounded-full', DOT[status], className)}
      data-status={status}
    />
  );
}

export function StatusChip({ status, label }: { status: RowStatus; label: string }) {
  return (
    <span
      className={cn(
        'inline-flex h-5 shrink-0 items-center gap-1.5 rounded-full border px-2 text-[11px] leading-none font-medium whitespace-nowrap',
        CHIP[status],
      )}
      data-status={status}
    >
      <StatusDot className="size-1.5" status={status} />
      {label}
    </span>
  );
}
