'use client';

import type { ReactNode } from 'react';

import { useConsoleShell } from '@/components/console-shell-context';
import { Stat, StatGroup } from '@/components/stat-card';

/** One figure in a card of its own, as Jobber's Timesheets draws them. */
export function Figure({ title, caption, value }: { title: string; caption?: string; value: ReactNode }) {
  return (
    <div className="bg-card flex min-w-44 flex-1 flex-col rounded-lg border p-4">
      <h3 className="text-heading text-base font-bold">{title}</h3>
      {caption ? <p className="text-muted-foreground text-xs">{caption}</p> : null}
      <span className="font-display text-heading mt-auto pt-4 text-3xl leading-none font-extrabold tabular-nums">{value}</span>
    </div>
  );
}

/** A page's four figures in the layout the console is in: a card each, or one panel of them. */
export function FigureRow({ label, figures }: { label: string; figures: { title: string; caption?: string; value: ReactNode }[] }) {
  if (useConsoleShell() === 'jobber')
    return (
      <section aria-label={label} className="grid grid-cols-2 gap-3 max-sm:[&_span]:text-2xl lg:grid-cols-4 [&>*]:min-w-0">
        {figures.map((figure) => (
          <Figure key={figure.title} {...figure} />
        ))}
      </section>
    );
  return (
    <StatGroup columns="grid-cols-2 lg:grid-cols-4">
      {figures.map(({ title, caption, value }) => (
        <Stat detail={caption} key={title} label={title} value={value} />
      ))}
    </StatGroup>
  );
}
