'use client';

import {
  CAMERA_APART_DAY_MINUTES,
  cameraAgainstTimesheet,
  cameraHeardRecently,
  shiftEndIsCertain,
  type CameraAgainstTimesheet,
  type CameraHours,
  type CameraShift,
} from '@texasrenters/shared';
import type { ReactNode } from 'react';

import { DayAxis, DayBar, SHIFT_FILL, TIMESHEET_FILL, TimesheetKey } from '@/components/cameras/camera-bar';
import { CamerasToMatch } from '@/components/cameras/match-camera';
import { Panel, PANEL_WITH_WIDE_TABLE } from '@/components/panel';
import { PersonDisc } from '@/components/schedule/calendar-visit';
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { barWindow, countWords, differenceParts, differenceWords, shiftSpans } from '@/lib/cameras';
import { businessToday } from '@/lib/clock';
import { formatDay, formatTime } from '@/lib/format';
import { asHours, workedSpan, type Timesheet } from '@/lib/timesheet-queries';
import { cn } from '@/lib/utils';

/**
 * How long each technician's camera was on shift, beside what the timesheet
 * says they worked (the office, 2026-12-30: "we want the time too to compare
 * it with the timesheet we have in the console"). Beside, never instead: the
 * timesheet's own hours are what they were, and nothing here changes them.
 */

export interface CameraDayRow {
  technicianId: string;
  technician: string;
  properties: number;
  shifts: CameraShift[];
  compared: CameraAgainstTimesheet;
  hasCamera: boolean;
}

export interface CameraDay {
  since: string;
  rows: CameraDayRow[];
  minutes: number;
  /** Matched cameras worn that day. */
  cameras: number;
  /** Somebody wore a camera nobody has said the owner of. */
  unmatched: boolean;
}

/**
 * Worth the office's look. Not on the first read of a camera there ever was:
 * it was already on, so its hours are only known to be at least that long.
 */
export const isFarApart = (compared: CameraAgainstTimesheet, shifts: readonly CameraShift[]) => compared.apart && shifts.every((shift) => shift.startedAfter !== null);

/** Null while there is nothing to set beside the timesheet: no cameras yet, or not loaded. */
export function cameraDay(sheet: Timesheet, hours: CameraHours | undefined, technicianId?: string): CameraDay | null {
  if (!hours?.since) return null;
  const shiftsOf = (id: string) => hours.shifts.filter((shift) => shift.technicianId === id);
  const matched = new Set(hours.matchedTechnicianIds);
  const row = (id: string, technician: string, seconds: number | null): CameraDayRow => {
    const span = seconds === null ? null : workedSpan(sheet, id);
    const shifts = shiftsOf(id);
    return {
      technicianId: id,
      technician,
      properties: sheet.visits.filter((visit) => visit.technicianId === id).length,
      shifts,
      compared: cameraAgainstTimesheet(shifts, span ? { ...span, seconds: seconds ?? 0 } : null),
      hasCamera: matched.has(id),
    };
  };
  const rows = sheet.totals.map((total) => row(total.technicianId, total.technician, total.totalSeconds));
  // On shift, and no hours at all: the one the office most wants to see.
  for (const shift of hours.shifts) {
    const id = shift.technicianId;
    if (!id || (technicianId && id !== technicianId) || rows.some((each) => each.technicianId === id)) continue;
    rows.push(row(id, shift.personName ?? shift.cameraName, null));
  }
  return {
    since: hours.since,
    rows,
    minutes: rows.reduce((sum, { compared }) => sum + (compared.camera?.minutes ?? 0), 0),
    cameras: new Set(rows.flatMap(({ shifts }) => shifts.map((shift) => shift.cameraId))).size,
    unmatched: hours.shifts.some((shift) => shift.technicianId === null),
  };
}

/** The first figure of the day, for either layout. */
export const cameraFigure = (day: CameraDay | null, date: string) =>
  day && date >= day.since ? { value: asHours(day.minutes * 60), caption: countWords(day.cameras, 'matched camera') } : null;

/** What stands between the day's figures and its rows. */
export function CameraDayPanels({ day, date, sheet, canMatch }: { day: CameraDay | null; date: string; sheet: Timesheet; canMatch: boolean }) {
  if (!day) return null;
  if (date < day.since) return <p className="text-muted-foreground mb-6 text-sm">Camera shift times start on {formatDay(day.since, 'long')}.</p>;
  return (
    <div className="mb-6 flex flex-col gap-4">
      {canMatch ? <CamerasToMatch /> : null}
      {day.rows.length ? <Comparison date={date} day={day} sheet={sheet} /> : null}
    </div>
  );
}

function Comparison({ day, date, sheet }: { day: CameraDay; date: string; sheet: Timesheet }) {
  const window = barWindow(
    date,
    day.rows.flatMap(({ shifts, compared }) => [...shiftSpans(shifts), ...(compared.timesheet ? [compared.timesheet] : [])]),
  );
  const title = 'Camera shift against the timesheet';
  return (
    <>
      <Panel actions={<TimesheetKey apart={`Yellow: more than ${CAMERA_APART_DAY_MINUTES} minutes apart`} />} className={PANEL_WITH_WIDE_TABLE} title={title}>
        <Table aria-label={title}>
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <TableHead className="w-[19%] px-3.5" scope="col">
                Technician
              </TableHead>
              <TableHead aria-label="The day" className="w-[29%] px-3.5" scope="col">
                <DayAxis window={window} />
              </TableHead>
              {['Camera shift', 'Timesheet', 'Difference'].map((head) => (
                <TableHead className="px-3.5 text-right" key={head} scope="col">
                  {head}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {day.rows.map((row) => (
              <TableRow key={row.technicianId}>
                <TableCell className="px-3.5">
                  <Technician name={row.technician} note={`${row.properties} ${row.properties === 1 ? 'property' : 'properties'}`} />
                </TableCell>
                <TableCell className="px-3.5">
                  <div className="flex flex-col gap-1">
                    {row.shifts.length ? (
                      <DayBar date={date} fill={SHIFT_FILL} label={`${row.technician}’s camera, ${rangeOf(row.compared.camera)}`} shifts={shiftSpans(row.shifts)} thin window={window} />
                    ) : (
                      <div className="h-3.5 rounded-[5px] border border-dashed" />
                    )}
                    {row.compared.timesheet ? (
                      <DayBar date={date} fill={TIMESHEET_FILL} label={`${row.technician}’s timesheet, ${rangeOf(row.compared.timesheet)}`} shifts={[row.compared.timesheet]} thin window={window} />
                    ) : (
                      <div className="h-3.5 rounded-[5px] border border-dashed" />
                    )}
                  </div>
                </TableCell>
                <TableCell className="px-3.5 text-right">
                  <CameraCell date={date} row={row} unmatched={day.unmatched} />
                </TableCell>
                <TableCell className="px-3.5 text-right">
                  {row.compared.timesheet ? <Pair big={asHours(row.compared.timesheet.minutes * 60)} small={<Range {...row.compared.timesheet} />} /> : <span className="text-muted-foreground">No hours</span>}
                </TableCell>
                <TableCell className="px-3.5 text-right">
                  <Difference row={row} />
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
          {day.rows.length > 1 ? (
            <TableFooter>
              <TableRow className="hover:bg-transparent">
                <TableHead className="px-3.5" scope="row">
                  Everyone
                </TableHead>
                <TableCell />
                <TableCell className="px-3.5 text-right font-mono tabular-nums">{asHours(day.minutes * 60)}</TableCell>
                <TableCell className="px-3.5 text-right font-mono tabular-nums">{asHours(sheet.totals.reduce((sum, total) => sum + total.totalSeconds, 0))}</TableCell>
                <TableCell />
              </TableRow>
            </TableFooter>
          ) : null}
        </Table>
      </Panel>
      <p className="text-muted-foreground text-sm">The timesheet’s own hours stay as they are. The camera’s are shown beside them and change nothing.</p>
    </>
  );
}

const rangeOf = (span: { from: string; to: string } | null) => (span ? `${formatTime(span.from)} to ${formatTime(span.to)}` : 'nothing');
/** The same on one line, wherever the table has the room to give. */
const Range = (span: { from: string; to: string }) => <span className="whitespace-nowrap">{rangeOf(span)}</span>;

export function Technician({ name, note }: { name: string; note: string }) {
  return (
    <div className="flex min-w-0 items-center gap-3">
      <PersonDisc className="size-[34px] text-xs" name={name} />
      <div className="min-w-0">
        <div className="text-heading font-semibold">{name}</div>
        <div className="text-muted-foreground text-xs">{note}</div>
      </div>
    </div>
  );
}

function Pair({ big, small, far = false }: { big: string; small: ReactNode; far?: boolean }) {
  return (
    <span className="flex flex-col items-end">
      <span className={cn('font-mono font-semibold whitespace-nowrap tabular-nums', far && 'text-warning')}>{big}</span>
      <span className="text-muted-foreground text-xs">{small}</span>
    </span>
  );
}

function CameraCell({ row: { compared, shifts, hasCamera }, date, unmatched }: { row: CameraDayRow; date: string; unmatched: boolean }) {
  if (!compared.camera) {
    if (hasCamera) return date === businessToday() ? <span className="text-muted-foreground">No camera shift yet</span> : <span className="text-warning font-semibold">No camera shift</span>;
    return <span className="text-muted-foreground">{unmatched ? 'Camera not matched yet' : 'No camera'}</span>;
  }
  const { from, to, minutes } = compared.camera;
  const last = shifts.reduce((latest, shift) => (shift.startedAt > latest.startedAt ? shift : latest));
  const lines = compared.stillOn
    ? cameraHeardRecently(to, new Date())
      ? `${formatTime(from)}, still on`
      : `${formatTime(from)}, last heard ${formatTime(to)}`
    : last.endedAt && !shiftEndIsCertain(last)
      ? `${formatTime(from)} to ${formatTime(to)}, when it was last heard`
      : <Range from={from} to={to} />;
  return <Pair big={asHours(minutes * 60)} small={lines} />;
}

function Difference({ row: { compared, shifts } }: { row: CameraDayRow }) {
  if (compared.difference === null) return null;
  if (compared.stillOn) return <span className="text-muted-foreground">Once the camera is off</span>;
  if (shifts.some((shift) => shift.startedAfter === null)) return <Pair big={differenceWords(compared.difference)} small="It was already on when it was first read" />;
  return <Pair big={differenceWords(compared.difference)} far={isFarApart(compared, shifts)} small={differenceParts(compared)} />;
}
