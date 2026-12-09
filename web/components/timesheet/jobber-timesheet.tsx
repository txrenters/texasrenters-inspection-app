'use client';

import { MapIcon, PencilIcon, ChevronRightIcon } from 'lucide-react';
import Link from 'next/link';
import { Fragment, useState, type ReactNode } from 'react';

import { PersonDisc } from '@/components/schedule/calendar-visit';
import { Button } from '@/components/ui/button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { formatDistance, formatTime } from '@/lib/format';
import {
  asHours,
  jobLabel,
  namedByOpenStreetMap,
  stopDetail,
  stopKind,
  stopTitle,
  technicianDay,
  type DayEntry,
  type Timesheet,
  type TimesheetTotal,
  type TimesheetVisit,
} from '@/lib/timesheet-queries';
import { cn } from '@/lib/utils';

/**
 * The timesheet as Jobber's reads: one row per technician with their hours,
 * opening into their day as a list -- each property, each drive and each stop,
 * when it started, when it ended and how long it took (the office, 2026-11-04:
 * "we should be able to determine the drive time, time on the property ...
 * where did they stop, like hardwares, convenient store including the name of
 * the stores").
 *
 * Everything on it is what the timesheet already reads; nothing here asks a
 * provider anything. A stop's name and kind were looked up once, on the
 * server, when the stop was found, and the map is a link, not a map.
 */

/** Below this a silence is not worth a mention. */
const QUIET_WORTH_SAYING_SECONDS = 60;

/**
 * The four kinds of time, in the colours the map draws them in (2026-12-10):
 * what each row of a day is, and the swatch beside its name.
 */
export const TIME_KINDS = {
  onsite: { label: 'On site', swatch: 'bg-[#8acc33]' },
  driving: { label: 'Driving', swatch: 'bg-[#3b8fe8]' },
  stop: { label: 'Stop', swatch: 'bg-[#f59e0b]' },
  general: {
    label: 'General time',
    swatch: 'bg-[repeating-linear-gradient(135deg,#7a8b91_0_3px,#4b5d64_3px_6px)]',
  },
} as const;

export function JobberTimesheet({
  sheet,
  date,
  canChange,
  onCorrect,
}: {
  sheet: Timesheet;
  date: string;
  canChange: boolean;
  onCorrect: (visit: TimesheetVisit) => void;
}) {
  const seesStops = sheet.stops !== undefined;
  const [open, setOpen] = useState<ReadonlySet<string>>(() =>
    // One technician needs no click to see their day.
    sheet.totals.length === 1 ? new Set([sheet.totals[0]!.technicianId]) : new Set(),
  );
  const everyoneOpen = sheet.totals.length > 0 && sheet.totals.every((row) => open.has(row.technicianId));
  const toggle = (technicianId: string) =>
    setOpen((current) => {
      const next = new Set(current);
      if (next.has(technicianId)) next.delete(technicianId);
      else next.add(technicianId);
      return next;
    });

  const sum = (pick: (row: TimesheetTotal) => number) => sheet.totals.reduce((total, row) => total + pick(row), 0);

  return (
    <>
      <section aria-label="The day at a glance" className="-mx-1 mb-6 overflow-x-auto px-1 pb-1">
        <div className="flex gap-3">
          <Figure caption="Inside a property’s circle" title="On site" value={asHours(sum((row) => row.onsiteSeconds))} />
          <Figure caption="Moving between places" title="Driving" value={asHours(sum((row) => row.drivingSeconds))} />
          <Figure caption="Stores, supply runs, lunch" title="Stops" value={asHours(sum((row) => row.stopSeconds))} />
          <Figure
            caption="Phone silent between two places"
            title="General time"
            value={asHours(sum((row) => row.generalSeconds))}
          />
          <Figure caption="First arrival to last departure" title="Total" value={asHours(sum((row) => row.totalSeconds))} />
        </div>
      </section>

      <div className="mb-3 flex items-center justify-between gap-2">
        <h2 className="text-heading text-lg font-bold">
          Team <span className="text-muted-foreground font-normal">({sheet.totals.length})</span>
        </h2>
        <Button
          onClick={() =>
            setOpen(everyoneOpen ? new Set() : new Set(sheet.totals.map((row) => row.technicianId)))
          }
          size="sm"
          variant="outline"
        >
          {everyoneOpen ? 'Collapse all' : 'Expand all'}
        </Button>
      </div>

      <ul className="flex flex-col gap-2">
        {sheet.totals.map((total) => (
          <li key={total.technicianId}>
            <TechnicianDay
              canChange={canChange}
              date={date}
              entries={technicianDay(sheet, total.technicianId)}
              onCorrect={onCorrect}
              onToggle={() => toggle(total.technicianId)}
              open={open.has(total.technicianId)}
              seesStops={seesStops}
              total={total}
            />
          </li>
        ))}
      </ul>

      {/* The licence the names are kept under asks for this. */}
      {sheet.stops?.some(namedByOpenStreetMap) ? (
        <p className="text-muted-foreground mt-3 text-xs">
          Place names ©{' '}
          <a
            className="underline-offset-2 hover:underline"
            href="https://www.openstreetmap.org/copyright"
            rel="noreferrer"
            target="_blank"
          >
            OpenStreetMap
          </a>{' '}
          contributors
        </p>
      ) : null}
    </>
  );
}

function Figure({ title, caption, value }: { title: string; caption: string; value: string }) {
  return (
    <div className="bg-card flex min-w-44 flex-1 flex-col rounded-lg border p-4">
      <h3 className="text-heading text-base font-bold">{title}</h3>
      <p className="text-muted-foreground text-xs">{caption}</p>
      <span className="font-display text-heading mt-auto pt-4 text-3xl leading-none font-extrabold tabular-nums">
        {value}
      </span>
    </div>
  );
}

/** One technician: a row with their hours, and their day beneath it once opened. */
function TechnicianDay({
  total,
  entries,
  open,
  onToggle,
  date,
  seesStops,
  canChange,
  onCorrect,
}: {
  total: TimesheetTotal;
  entries: DayEntry[];
  open: boolean;
  onToggle: () => void;
  date: string;
  seesStops: boolean;
  canChange: boolean;
  onCorrect: (visit: TimesheetVisit) => void;
}) {
  const panelId = `day-${total.technicianId}`;
  return (
    <div className="overflow-hidden rounded-lg border">
      <h3>
        <button
          aria-controls={panelId}
          aria-expanded={open}
          className="bg-muted/60 hover:bg-muted flex w-full items-center gap-3 px-4 py-3 text-left"
          onClick={onToggle}
          type="button"
        >
          <ChevronRightIcon
            aria-hidden
            className={cn('text-muted-foreground size-4 shrink-0 transition-transform', open && 'rotate-90')}
          />
          <PersonDisc className="size-7 text-[10px]" name={total.technician} />
          <span className="text-heading min-w-0 flex-1 truncate font-semibold">{total.technician}</span>
          <span className="text-muted-foreground hidden gap-3 text-xs md:flex">
            <span>On site {asHours(total.onsiteSeconds)}</span>
            <span>Driving {asHours(total.drivingSeconds)}</span>
            <span>Stops {asHours(total.stopSeconds)}</span>
            <span>General time {asHours(total.generalSeconds)}</span>
          </span>
          <span className="text-success font-semibold tabular-nums">{asHours(total.totalSeconds)}</span>
        </button>
      </h3>
      {open ? (
        <div id={panelId}>
          <Table aria-label={`${total.technician}’s day`}>
            {/* Not sticky: a page of open days would stack their heads under the top bar. */}
            <TableHeader className="sr-only md:not-sr-only lg:static">
              <TableRow className="hover:bg-transparent">
                <TableHead className="w-36 px-4" scope="col">
                  What
                </TableHead>
                <TableHead className="px-4" scope="col">
                  Where
                </TableHead>
                <TableHead className="hidden px-4 text-right md:table-cell" scope="col">
                  From
                </TableHead>
                <TableHead className="hidden px-4 text-right md:table-cell" scope="col">
                  To
                </TableHead>
                <TableHead className="px-4 text-right" scope="col">
                  Time
                </TableHead>
                <TableHead scope="col">
                  <span className="sr-only">Actions</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {entries.map((entry) => (
                <EntryRow
                  canChange={canChange}
                  date={date}
                  entry={entry}
                  key={entry.key}
                  onCorrect={onCorrect}
                />
              ))}
            </TableBody>
          </Table>
          <div className="text-muted-foreground flex flex-wrap items-center gap-x-4 gap-y-1 border-t px-4 py-2.5 text-xs">
            <span>On site {asHours(total.onsiteSeconds)}</span>
            <span>Driving {asHours(total.drivingSeconds)}</span>
            <span>Stops {asHours(total.stopSeconds)}</span>
            <span>General time {asHours(total.generalSeconds)}</span>
            {seesStops ? (
              <Link
                className="text-foreground ml-auto inline-flex items-center gap-1 font-semibold underline-offset-2 hover:underline"
                href={`/map?${new URLSearchParams({ technician: total.technicianId, date }).toString()}`}
              >
                <MapIcon aria-hidden className="size-3.5" />
                See the day on the map
              </Link>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}

/**
 * One line of the day, as board 3 of the approved canvas draws it
 * (2026-12-10): what kind of time it was, where, from, to and how long.
 */
function EntryRow({
  entry,
  date,
  canChange,
  onCorrect,
}: {
  entry: DayEntry;
  date: string;
  canChange: boolean;
  onCorrect: (visit: TimesheetVisit) => void;
}) {
  const details: string[] = [];
  let what: keyof typeof TIME_KINDS;
  let where: ReactNode;
  let action: ReactNode = null;

  if (entry.kind === 'visit') {
    const { visit } = entry;
    what = 'onsite';
    where = (
      <>
        <span className="text-heading font-semibold">{visit.address ?? 'A property'}</span>
        <Jobs visit={visit} />
      </>
    );
    if (visit.adjusted) details.push('Corrected');
    if (visit.addedByHand) details.push('Added by hand');
    if (visit.stays > 1)
      details.push(
        `Stepped out ${visit.stays - 1} ${visit.stays === 2 ? 'time' : 'times'}` +
          (entry.steppedOutSeconds >= 60 ? ` (${asHours(entry.steppedOutSeconds)})` : ''),
      );
    // A silent phone at the property stays on site, and says so.
    if (visit.quietSeconds >= QUIET_WORTH_SAYING_SECONDS)
      details.push(`Phone quiet ${asHours(visit.quietSeconds)}, counted`);
    if (canChange)
      action = (
        <Button
          aria-label={`Correct the time at ${visit.address ?? 'this property'}`}
          onClick={() => onCorrect(visit)}
          size="icon-sm"
          variant="ghost"
        >
          <PencilIcon />
        </Button>
      );
  } else if (entry.kind === 'drive') {
    const { drive } = entry;
    const silent = drive.kind === 'GENERAL';
    what = silent ? 'general' : 'driving';
    where = (
      <span className="text-heading">
        {silent ? silenceWords(drive.distanceMeters) : (driveRoute(entry.from, entry.to) ?? 'Between places')}
      </span>
    );
    if (silent) details.push(driveRoute(entry.from, entry.to) ?? '');
    else {
      if (drive.distanceMeters !== null && drive.distanceMeters >= 100) details.push(formatDistance(drive.distanceMeters));
      // A row read before the drive and the silence were split carries both.
      if (drive.quietSeconds >= QUIET_WORTH_SAYING_SECONDS)
        details.push(`${asHours(drive.quietSeconds)} of it phone silent`);
    }
  } else {
    const { stop } = entry;
    what = 'stop';
    const detail = stopDetail(stop);
    const kindOfPlace = stopKind(stop);
    where = <span className="text-heading font-semibold">{stopTitle(stop)}</span>;
    // "Home improvement store", then where it is.
    if (kindOfPlace) details.push(kindOfPlace);
    if (detail) details.push(detail);
    if (stop.quietSeconds >= QUIET_WORTH_SAYING_SECONDS) details.push(`Phone quiet ${asHours(stop.quietSeconds)}`);
    action = (
      <Button asChild size="icon-sm" variant="ghost">
        <Link
          aria-label={`Show ${stopTitle(stop)} on the map`}
          href={`/map?${new URLSearchParams({ technician: stop.technicianId, date }).toString()}`}
        >
          <MapIcon />
        </Link>
      </Button>
    );
  }
  const kind = TIME_KINDS[what];
  const shownDetails = details.filter(Boolean);

  return (
    <TableRow className={cn('align-top', entry.kind === 'drive' && 'bg-muted/25')}>
      <TableCell className="px-4 align-top">
        <span className="flex items-center gap-2 whitespace-nowrap">
          <span aria-hidden className={cn('size-2.5 shrink-0 rounded-[3px]', kind.swatch)} />
          <span className="text-heading font-medium">{kind.label}</span>
        </span>
      </TableCell>
      <TableCell className="px-4 align-top">
        <div className="flex min-w-0 flex-col gap-0.5">
          {where}
          {shownDetails.length ? (
            <span className="text-muted-foreground text-xs">
              <Details items={shownDetails} />
            </span>
          ) : null}
        </div>
        {/* On a phone the times fold under the place. */}
        <div className="text-muted-foreground mt-1 font-mono text-xs tabular-nums md:hidden">
          {formatTime(entry.startedAt)} – {formatTime(entry.endedAt)}
        </div>
      </TableCell>
      <TableCell className="hidden px-4 text-right align-top font-mono whitespace-nowrap tabular-nums md:table-cell">
        {formatTime(entry.startedAt)}
      </TableCell>
      <TableCell className="hidden px-4 text-right align-top font-mono whitespace-nowrap tabular-nums md:table-cell">
        {formatTime(entry.endedAt)}
      </TableCell>
      <TableCell className="px-4 text-right align-top font-semibold whitespace-nowrap tabular-nums">
        {asHours(entry.seconds)}
      </TableCell>
      <TableCell className="w-10 py-2 pr-2 text-right align-top jobber:py-2">{action}</TableCell>
    </TableRow>
  );
}

/**
 * A silence between two places, in words: how far apart the phone was before
 * and after it, which is what says whether they went anywhere.
 */
export function silenceWords(distanceMeters: number | null): string {
  if (distanceMeters === null) return 'Phone silent';
  if (distanceMeters < 200) return 'Phone silent · back in the same place';
  return `Phone silent · back ${formatDistance(distanceMeters)} away`;
}

/** "From 1 Oak St to The Home Depot", with whatever of it the day knows. */
export function driveRoute(from: string | null, to: string | null): string | null {
  if (from && to) return `From ${from} to ${to}`;
  if (to) return `To ${to}`;
  if (from) return `From ${from}`;
  return null;
}

function Details({ items }: { items: string[] }) {
  return (
    <span className="flex flex-wrap gap-x-1.5">
      {items.map((item, index) => (
        <Fragment key={item}>
          {index ? <span aria-hidden>·</span> : null}
          <span>{item}</span>
        </Fragment>
      ))}
    </span>
  );
}

/**
 * What the technician was there to do, linked to each inspection, as Jobber's
 * entry titles link to the job. The benefit package is said beside it.
 */
function Jobs({ visit }: { visit: TimesheetVisit }) {
  const jobber = visit.jobber ?? [];
  if (!visit.jobs.length && !jobber.length)
    return <span className="text-muted-foreground text-xs">No visit booked</span>;
  return (
    <span className="flex flex-wrap gap-x-1.5 text-xs">
      {visit.jobs.map((job, index) => (
        // With its place in the list: the key must hold even if a visit is
        // ever listed twice, rather than React dropping one of them.
        <Fragment key={`${index}:${job.inspectionId}`}>
          {index ? (
            <span aria-hidden className="text-muted-foreground">
              +
            </span>
          ) : null}
          <Link className="underline underline-offset-2" href={`/inspections/${job.inspectionId}`}>
            {jobLabel(job)}
          </Link>
        </Fragment>
      ))}
      {visit.jobs.some((job) => job.benefitPackage) ? (
        <span className="text-muted-foreground font-normal">· Benefit package</span>
      ) : null}
      {/* What Jobber had them there for, when the app has no job there. */}
      {jobber.map((job, index) => (
        <span className="text-muted-foreground" key={`jobber:${index}`}>
          {index || visit.jobs.length ? '· ' : ''}
          {job.title ?? 'Jobber visit'}
          {job.jobNumber ? ` #${job.jobNumber}` : ''} (Jobber)
        </span>
      ))}
    </span>
  );
}
