import type { ReactNode } from 'react';

import { cn } from '@/lib/utils';

/**
 * The one style for a section's NAME (console-development): small, uppercase,
 * tracked mono, muted. Panels, figure groups, card titles (`variant="label"`)
 * and any hand-made section heading use this, so a name never competes with
 * the values under it.
 */
export const SECTION_LABEL = 'text-muted-foreground font-mono text-[10.5px] font-medium tracking-[0.12em] uppercase';

/**
 * For a panel that holds a table with a sticky head. `overflow-hidden` makes the
 * panel the head's scroll container, and the head is then drawn an app bar's
 * height down it, over the first row; `clip` rounds the corners without that.
 */
export const PANEL_WITH_TABLE = 'overflow-clip';
/** The same where the table needs about 58rem: beside the sidebar there is less than that until `xl`, so it scrolls sideways until then. */
export const PANEL_WITH_WIDE_TABLE =
  'overflow-clip max-xl:[&_[data-slot=table-container]]:overflow-x-auto max-xl:[&_[data-slot=table]]:min-w-[58rem] max-xl:[&_thead]:static';

/**
 * One bordered surface per topic, rows split by hairlines inside it.
 *
 * The console used Card + CardHeader + CardTitle for this, which renders the
 * panel's name as a bold heading the same weight as the page's own sections,
 * so a dashboard of four panels read as four competing headlines. A panel's
 * name is a LABEL: small, uppercase, tracked, muted. It says what the box is
 * without asking to be read first. (console-development, 2026-10-09.)
 */
export function Panel({
  title,
  count,
  countTone = 'default',
  actions,
  children,
  className,
  bodyClassName,
  heading = false,
}: {
  /**
   * The title in words at reading size, not as a small uppercase label: for a
   * panel that sits among the dashboard's chart cards, whose titles are words.
   */
  heading?: boolean;
  title: string;
  /** A figure beside the name, e.g. how many rows need a person. */
  count?: ReactNode;
  countTone?: 'default' | 'warning';
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
  bodyClassName?: string;
}) {
  return (
    <section className={cn('bg-card overflow-hidden rounded-xl border', className)}>
      <header className="flex min-h-11 items-center gap-3 border-b px-4 py-2">
        {/* Jobber's section heading in the Jobber-style shell: bold words, not a label. */}
        <h2 className={cn(heading ? 'text-[15px] font-semibold' : SECTION_LABEL, 'jobber:text-heading jobber:font-sans jobber:text-base jobber:font-bold jobber:tracking-normal jobber:normal-case')}>{title}</h2>
        {count !== undefined && count !== null ? (
          <span
            className={cn(
              'font-mono text-xs tabular-nums',
              countTone === 'warning' ? 'text-warning' : 'text-muted-foreground',
            )}
          >
            {count}
          </span>
        ) : null}
        {actions ? <div className="ml-auto flex items-center gap-1">{actions}</div> : null}
      </header>
      <div className={bodyClassName}>{children}</div>
    </section>
  );
}

/**
 * A row in a panel: a tone dot, a line, and a quieter line under it. The dot
 * is the only colour; the words stay in the ordinary text colours.
 */
export function PanelRow({
  tone = 'muted',
  title,
  detail,
  trailing,
  className,
}: {
  tone?: 'warning' | 'destructive' | 'success' | 'info' | 'muted';
  title: ReactNode;
  detail?: ReactNode;
  trailing?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn('flex flex-wrap items-start gap-x-3 gap-y-2 px-4 py-2.5 sm:flex-nowrap', className)}>
      <span
        aria-hidden
        className={cn(
          'mt-[7px] size-1.5 shrink-0 rounded-full',
          tone === 'warning' && 'bg-warning',
          tone === 'destructive' && 'bg-destructive',
          tone === 'success' && 'bg-success',
          tone === 'info' && 'bg-info',
          tone === 'muted' && 'bg-muted-foreground/50',
        )}
      />
      <div className="min-w-0 flex-1">
        <div className="text-sm">{title}</div>
        {detail ? <div className="text-muted-foreground mt-0.5 text-xs break-words">{detail}</div> : null}
      </div>
      {/* Under the words on a phone, beside them from `sm`: three action
          buttons beside a sentence squeezed the sentence to nothing at 375px. */}
      {trailing ? <div className="basis-full pl-[18px] sm:basis-auto sm:shrink-0 sm:pl-0">{trailing}</div> : null}
    </div>
  );
}
