'use client';

import {
  CAMERA_APART_DAY_MINUTES,
  CAMERA_APART_WEEK_MINUTES,
  cameraAgainstTimesheet,
  type CameraAgainstTimesheet,
  type CameraHours,
  type CameraShift,
  type TimesheetWeek,
} from '@texasrenters/shared';
import { ChevronLeftIcon, ChevronRightIcon } from 'lucide-react';

import { FigureRow } from '@/components/figure-row';
import { Panel, PANEL_WITH_WIDE_TABLE } from '@/components/panel';
import { EmptyState } from '@/components/states';
import { isFarApart, Technician } from '@/components/timesheet/camera-hours';
import { Button } from '@/components/ui/button';
import { DatePicker } from '@/components/ui/date-picker';
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { countWords, differenceWords } from '@/lib/cameras';
import { businessToday, shiftDay } from '@/lib/clock';
import { asHours, weekOf } from '@/lib/timesheet-queries';
import { cn } from '@/lib/utils';

/**
 * A week of the timesheet, each day's camera shift beside its hours
 * (2026-12-30). Somebody who may not see the cameras reads the hours alone.
 */

const part = (day: string, options: Intl.DateTimeFormatOptions) => new Date(`${day}T00:00:00.000Z`).toLocaleDateString('en-US', { ...options, timeZone: 'UTC' });

/** "December 13 to 19", or with both months where it spans two. */
export function weekWords(date: string, month: 'long' | 'short' = 'long'): string {
  const days = weekOf(date);
  const [first, last] = [days[0]!, days[6]!];
  const from = part(first, { month, day: 'numeric' });
  return `${from} to ${first.slice(0, 7) === last.slice(0, 7) ? part(last, { day: 'numeric' }) : part(last, { month, day: 'numeric' })}`;
}

/** The week before, the week, the week after: the day stepper's shape. */
export function WeekFilter({ date, onChange }: { date: string; onChange: (day: string) => void }) {
  const today = businessToday();
  const thisWeek = weekOf(date).includes(today);
  const go = (day: string) => onChange(day > today ? today : day);
  return (
    <div aria-label="The week to show" className="flex flex-wrap items-center gap-1" role="group">
      <Button aria-label="The week before" onClick={() => go(shiftDay(date, -7))} size="icon" variant="outline">
        <ChevronLeftIcon />
      </Button>
      <DatePicker aria-label={`The week to show: ${weekWords(date)}`} className="w-auto min-w-48" max={today} onChange={(day) => (day ? go(day) : undefined)} text={weekWords(date, 'short')} value={date} />
      <Button aria-label="The week after" disabled={thisWeek} onClick={() => go(shiftDay(date, 7))} size="icon" variant="outline">
        <ChevronRightIcon />
      </Button>
      {thisWeek ? null : (
        <Button onClick={() => onChange(today)} size="sm" variant="secondary">
          This week
        </Button>
      )}
    </div>
  );
}

interface Cell {
  day: string;
  compared: CameraAgainstTimesheet;
  shifts: CameraShift[];
  /** Theirs to have on, on a day the cameras were being read. */
  expected: boolean;
  far: boolean;
}
interface Row {
  technicianId: string;
  technician: string;
  cells: Cell[];
}

export function weekRows(week: TimesheetWeek, hours: CameraHours | undefined, technicianId?: string): Row[] {
  const names = new Map(week.technicians.map((each) => [each.technicianId, each.technician]));
  for (const shift of hours?.shifts ?? []) if (shift.technicianId && !names.has(shift.technicianId)) names.set(shift.technicianId, shift.personName ?? shift.cameraName);
  const matched = new Set(hours?.matchedTechnicianIds);
  return [...names]
    .filter(([id]) => !technicianId || id === technicianId)
    .sort(([, left], [, right]) => left.localeCompare(right))
    .map(([id, technician]) => {
      const worked = week.technicians.find((each) => each.technicianId === id)?.days ?? {};
      return {
        technicianId: id,
        technician,
        cells: week.days.map((day) => {
          const sheet = worked[day];
          const shifts = (hours?.shifts ?? []).filter((shift) => shift.technicianId === id && shift.date === day);
          const compared = cameraAgainstTimesheet(shifts, sheet ? { from: sheet.arrivedAt, to: sheet.leftAt, seconds: sheet.totalSeconds } : null);
          return { day, shifts, compared, expected: matched.has(id) && hours?.since != null && day >= hours.since, far: isFarApart(compared, shifts) };
        }),
      };
    });
}

const cameraMinutes = (cells: readonly Cell[]) => cells.reduce((sum, { compared }) => sum + (compared.camera?.minutes ?? 0), 0);
const sheetMinutes = (cells: readonly Cell[]) => cells.reduce((sum, { compared }) => sum + (compared.timesheet?.minutes ?? 0), 0);
/** Worked, theirs to have a camera on, and none was: said once the day is over. */
const isMissing = ({ compared, expected, day }: Cell, today: string) => expected && day < today && !compared.camera && compared.timesheet !== null;

export function WeekAgainstCameras({ week, hours, technicianId }: { week: TimesheetWeek; hours: CameraHours | undefined; technicianId?: string }) {
  const today = businessToday();
  const rows = weekRows(week, hours, technicianId);
  const cameras = hours?.since != null && hours.since <= week.days[6]!;
  if (!rows.length) return <EmptyState description="Nobody was inside the circle of a property they had a visit at." title="Nothing recorded in this week" />;

  // Monday to Friday, and a weekend day only when somebody worked it.
  const shown = week.days.flatMap((day, index) => (index > 0 && index < 6) || rows.some(({ cells }) => cells[index]!.compared.timesheet || cells[index]!.compared.camera) ? [index] : []);
  const every = rows.flatMap(({ cells }) => cells);
  const missing = rows.flatMap(({ technician, cells }) => cells.filter((cell) => isMissing(cell, today)).map((cell) => `${technician}, ${part(cell.day, { weekday: 'long' })}`));
  const wearing = rows.filter(({ cells }) => cells.some(({ compared }) => compared.camera)).length;
  const title = cameras ? 'Camera shift against the timesheet' : 'Hours by technician';
  const total = cameras ? cameraMinutes : sheetMinutes;

  return (
    <div className="flex flex-col gap-4">
      {cameras ? (
        <FigureRow
          figures={[
            { title: 'Camera shift', caption: countWords(wearing, 'technician'), value: asHours(cameraMinutes(every) * 60) },
            { title: 'Timesheet', caption: 'First arrival to last departure', value: asHours(sheetMinutes(every) * 60) },
            { title: `Days more than ${CAMERA_APART_DAY_MINUTES} minutes apart`, caption: 'Shown in yellow', value: every.filter(({ far }) => far).length },
            { title: 'Days with no camera shift', caption: missing.length > 2 ? 'Shown in yellow' : missing.join('; ') || 'None', value: missing.length },
          ]}
          label="The week at a glance"
        />
      ) : null}
      <Panel
        actions={
          cameras ? (
            <span className="text-warning text-xs">
              Yellow: more than {CAMERA_APART_DAY_MINUTES} minutes apart in a day, or {CAMERA_APART_WEEK_MINUTES === 60 ? 'an hour' : `${CAMERA_APART_WEEK_MINUTES} minutes`} in the week
            </span>
          ) : undefined
        }
        className={PANEL_WITH_WIDE_TABLE}
        title={title}
      >
        <Table aria-label={title}>
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <TableHead className="w-[19%] px-3.5" scope="col">
                Technician
              </TableHead>
              {shown.map((index) => (
                <TableHead className="px-3.5" key={index} scope="col">
                  {part(week.days[index]!, { weekday: 'short' })} {part(week.days[index]!, { day: 'numeric' })}
                </TableHead>
              ))}
              <TableHead className="w-[15%] px-3.5" scope="col">
                Week
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map(({ technicianId: id, technician, cells }) => {
              const worked = cells.filter(({ compared }) => compared.timesheet).length;
              return (
                <TableRow key={id}>
                  <TableCell className="px-3.5">
                    <Technician name={technician} note={`${worked} ${worked === 1 ? 'day' : 'days'} worked`} />
                  </TableCell>
                  {shown.map((index) => (
                    <TableCell className="px-3.5 align-top" key={index}>
                      <DayCell cell={cells[index]!} today={today} />
                    </TableCell>
                  ))}
                  <TableCell className="px-3.5 align-top">
                    <WeekCell cells={cells} today={today} />
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
          {rows.length > 1 ? (
            <TableFooter>
              <TableRow className="hover:bg-transparent">
                <TableHead className="px-3.5" scope="row">
                  Everyone
                </TableHead>
                {shown.map((index) => (
                  <TableCell className="px-3.5 font-mono tabular-nums" key={index}>
                    {asHours(total(rows.map(({ cells }) => cells[index]!)) * 60)}
                  </TableCell>
                ))}
                <TableCell className="px-3.5 font-mono tabular-nums">{asHours(total(every) * 60)}</TableCell>
              </TableRow>
            </TableFooter>
          ) : null}
        </Table>
      </Panel>
    </div>
  );
}

const Hours = ({ minutes }: { minutes: number }) => <span className="font-mono font-semibold whitespace-nowrap tabular-nums">{asHours(minutes * 60)}</span>;
const Sheet = ({ minutes }: { minutes: number | null }) => <span className="text-muted-foreground text-[13px] whitespace-nowrap">{minutes === null ? 'Nothing on the timesheet' : `Timesheet ${asHours(minutes * 60)}`}</span>;
const Apart = ({ minutes, far, note = '' }: { minutes: number; far: boolean; note?: string }) => (
  <span className={cn('text-[13px] font-semibold', far && 'text-warning')}>
    {differenceWords(minutes)}
    {note}
  </span>
);

function DayCell({ cell, today }: { cell: Cell; today: string }) {
  const { compared, expected, far, day } = cell;
  if (!compared.camera && !compared.timesheet) return <span className="text-muted-foreground">{day > today ? '' : day === today ? 'Nothing yet' : 'Off'}</span>;
  return (
    <div className="flex flex-col gap-0.5">
      {compared.camera ? (
        <Hours minutes={compared.camera.minutes} />
      ) : isMissing(cell, today) ? (
        <span className="text-warning font-semibold">No camera shift</span>
      ) : expected ? (
        <span className="text-muted-foreground">No camera shift yet</span>
      ) : null}
      <Sheet minutes={compared.timesheet?.minutes ?? null} />
      {compared.stillOn ? <span className="text-[13px] font-semibold">Still on</span> : compared.difference !== null ? <Apart far={far} minutes={compared.difference} /> : null}
    </div>
  );
}

/**
 * The week's difference is over the days there is something to compare: a day
 * before the cameras were read, or one still going, would make it look days
 * long. Where that leaves any of the hours above out, it says so.
 */
function WeekCell({ cells, today }: { cells: Cell[]; today: string }) {
  const comparable = cells.filter((cell) => (cell.compared.difference !== null && !cell.compared.stillOn) || isMissing(cell, today));
  const minutes = cameraMinutes(comparable) - sheetMinutes(comparable);
  const whole = cells.every((cell) => comparable.includes(cell) || (!cell.compared.camera && !cell.compared.timesheet));
  const hasCamera = cells.some(({ compared, expected }) => compared.camera || expected);
  return (
    <div className="flex flex-col gap-0.5">
      {hasCamera ? <Hours minutes={cameraMinutes(cells)} /> : null}
      <Sheet minutes={sheetMinutes(cells)} />
      {comparable.length ? <Apart far={Math.abs(minutes) > CAMERA_APART_WEEK_MINUTES} minutes={minutes} note={whole ? '' : ', on the days with both'} /> : null}
    </div>
  );
}
