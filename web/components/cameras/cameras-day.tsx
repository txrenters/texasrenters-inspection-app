'use client';

import type { CameraLiveUse, CameraRecording, CameraShift, ConsoleCamera } from '@texasrenters/shared';
import { shiftCountedTo, shiftEndIsCertain, shiftMinutes, shiftStartIsCertain } from '@texasrenters/shared';
import { BatteryChargingIcon, CctvIcon, EllipsisIcon, PauseIcon, PlayIcon, TriangleAlertIcon } from 'lucide-react';
import { useRef, useState, type ReactNode } from 'react';

import { BarKey, DayAxis, DayBar, RECORDING_FILL, SHIFT_FILL, type BarWindow } from '@/components/cameras/camera-bar';
import { CommandButtons, commandLabel, commandsFor, useCameraCommands, type CameraCommands } from '@/components/cameras/camera-commands';
import { LiveView } from '@/components/cameras/live-view';
import { MatchDialog } from '@/components/cameras/match-camera';
import { RecordingPlayer, type RecordingPlayerHandle } from '@/components/cameras/recording-player';
import { DayFilter } from '@/components/day-filter';
import { FigureRow } from '@/components/figure-row';
import { PageHeader } from '@/components/page-header';
import { Panel, PANEL_WITH_TABLE, PANEL_WITH_WIDE_TABLE } from '@/components/panel';
import { PersonDisc } from '@/components/schedule/calendar-visit';
import { EmptyState, ErrorState, PageSkeleton } from '@/components/states';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { usePermissions } from '@/lib/auth';
import {
  agoWords,
  barWindow,
  cameraRows,
  countWords,
  recordedSeconds,
  rowName,
  rowSeconds,
  shiftEndWords,
  shiftSpans,
  shiftStartWords,
  useCameraRecordings,
  useCamerasDay,
  type CameraRow,
} from '@/lib/cameras';
import { businessDayRange, businessToday } from '@/lib/clock';
import { formatDay, formatTime } from '@/lib/format';
import { asHours } from '@/lib/timesheet-queries';
import { useNow } from '@/lib/use-now';
import { cn } from '@/lib/utils';

/**
 * The office's body cameras, one Texas day at a time (2026-12-30, as the
 * approved canvas draws it): who is on shift, who is recording, how long each
 * camera was on, and the day's recordings -- with a live view of a camera on
 * shift, for whoever may watch.
 */

/** Below this a camera is about to go quiet by itself. */
const LOW_BATTERY = 15;
/** The clock the page shows its "ago" by. */
const TICK_MS = 10_000;

const recordingSpans = (recordings: readonly CameraRecording[]) => recordings.flatMap((each) => (each.endedAt ? [{ from: each.startedAt, to: each.endedAt }] : []));
const lastShift = (row: CameraRow) => row.shifts[row.shifts.length - 1] ?? null;
const shiftNow = (row: CameraRow) => row.shifts.find((shift) => !shift.endedAt) ?? null;

export function CamerasDayPage() {
  const { has } = usePermissions();
  const today = businessToday();
  const [chosen, setChosen] = useState<string | null>(null);
  // Not kept as today's date: a page left open over midnight moves to the new day.
  const date = chosen ?? today;
  const isToday = date === today;
  const day = useCamerasDay(date);
  const connected = day.data !== undefined && day.data.connection.state !== 'NOT_CONFIGURED';
  const recordings = useCameraRecordings(date, connected);
  const now = useNow(TICK_MS);
  const commands = useCameraCommands(has('cameras:control'), now);
  const [pickedKey, setPickedKey] = useState<string | null>(null);
  const [watchingId, setWatchingId] = useState<string | null>(null);
  const [matching, setMatching] = useState<ConsoleCamera | null>(null);
  const [playingId, setPlayingId] = useState<string | null>(null);

  const changeDay = (next: string | null) => {
    setChosen(next === today ? null : next);
    setPickedKey(null);
    setPlayingId(null);
  };
  /** Seconds since the page's facts were read: the server's own reckoning of "ago" is counted on from it. */
  const elapsed = Math.max(0, (now - day.dataUpdatedAt) / 1_000);
  const secondsSince = (instant: string | null) => (instant && day.data ? (Date.parse(day.data.asOf) - Date.parse(instant)) / 1_000 + elapsed : null);
  const readAgo = secondsSince(day.data?.connection.lastReadAt ?? null);

  const header = (
    <PageHeader
      actions={
        <>
          {isToday && day.data?.connection.state === 'WORKING' && readAgo !== null ? (
            <span className="text-muted-foreground inline-flex items-center gap-2 pr-1 text-[13px]">
              <span aria-hidden className="bg-success size-2 rounded-full" />
              Read from Plix {agoWords(readAgo)}
            </span>
          ) : null}
          <DayFilter allowAllDates={false} label="The day to show" max={today} onChange={changeDay} short value={date} />
        </>
      }
      description={formatDay(date, 'long')}
      info={
        <>
          <p>
            The server reads every camera from Plix once a minute and writes down when a shift starts and ends, so these times are right to about a minute.
            Plix keeps no history of shifts: there are none from before the server first read the cameras.
          </p>
          <p>A camera not heard from in half an hour is silent. Its shift is counted to when it was last heard.</p>
        </>
      }
      infoLabel="Where these times come from"
      title="Cameras"
    />
  );

  if (day.isPending) return <>{header}<PageSkeleton /></>;
  if (day.isError && !day.data) return <>{header}<ErrorState error={day.error} retry={() => void day.refetch()} /></>;
  const data = day.data!;
  const { connection } = data;

  if (connection.state === 'NOT_CONFIGURED' || (connection.state === 'WAITING' && !data.cameras.length))
    return (
      <>
        {header}
        {connection.state === 'NOT_CONFIGURED' ? (
          <EmptyState
            description="Plix is reviewing the request sent on December 30. This page fills in by itself once their key is on the server."
            icon={CctvIcon}
            title="The cameras are not connected yet"
          />
        ) : (
          <EmptyState description="The key is on the server. Plix is read once a minute, so this page fills in within one or two." icon={CctvIcon} title="Waiting for the first answer from Plix" />
        )}
      </>
    );

  const listed = recordings.data?.recordings ?? [];
  const rows = cameraRows(data, listed, isToday);
  const picked = rows.find((row) => row.key === pickedKey) ?? rows[0] ?? null;
  const dayStart = businessDayRange(date)?.from;
  const window = barWindow(date, [...rows.flatMap((row) => shiftSpans(row.shifts)), ...recordingSpans(listed), ...(isToday ? [{ from: data.asOf, to: data.asOf }] : [])]);
  const watching = rows.find((row) => row.camera?.id === watchingId) ?? null;
  const usedUp = data.live.dailyMinutes > 0 && data.live.usedSeconds >= data.live.dailyMinutes * 60;
  const mayWatch = has('cameras:watch');
  const actions: RowActions = {
    commands,
    mayWatch,
    usedUp,
    watch: (camera) => setWatchingId(camera.id),
    match: has('inspections:manage') ? setMatching : null,
  };
  const pick = (row: CameraRow) => {
    setPickedKey(row.key);
    setPlayingId(null);
  };

  return (
    <>
      {header}
      <div className="flex flex-col gap-4">
        {connection.state === 'FAILING' ? (
          <Alert variant="warning">
            <TriangleAlertIcon />
            <AlertTitle>{connection.lastReadAt ? `Plix has not answered since ${formatTime(connection.lastReadAt)}` : 'Plix has not answered yet'}</AlertTitle>
            <AlertDescription>
              {[connection.problem, connection.lastReadAt && isToday ? `Everyone is shown as of ${formatTime(connection.lastReadAt)}.` : null, 'The server asks again every minute.'].filter(Boolean).join(' ')}
            </AlertDescription>
          </Alert>
        ) : null}
        {isToday && usedUp && mayWatch ? (
          <Alert>
            <TriangleAlertIcon />
            <AlertTitle>Live view is used up for today</AlertTitle>
            <AlertDescription>All {data.live.dailyMinutes} minutes are used. It opens again at midnight, Texas time. Shift times and recordings still work.</AlertDescription>
          </Alert>
        ) : null}
        <Figures cameras={data.cameras.length} isToday={isToday} live={data.live} recordings={listed} rows={rows} seconds={rows.reduce((sum, row) => sum + rowSeconds(row, dayStart), 0)} />
        {recordings.isError ? (
          <Alert variant="warning">
            <TriangleAlertIcon />
            <AlertTitle>The recordings could not be read</AlertTitle>
            <AlertDescription>
              <p>{recordings.error.message} Shift times are not affected.</p>
              <Button className="mt-1" onClick={() => void recordings.refetch()} size="sm" variant="outline">
                Try again
              </Button>
            </AlertDescription>
          </Alert>
        ) : null}
        {recordings.data?.more ? <p className="text-muted-foreground text-sm">Plix has more recordings that day than are listed here.</p> : null}
        {data.since && date < data.since ? <p className="text-muted-foreground text-sm">Shift times start on {formatDay(data.since, 'long')}. Before that there are only the recordings.</p> : null}
        <Panel actions={<BarKey />} className={PANEL_WITH_WIDE_TABLE} title={isToday ? 'Everyone today' : 'Everyone that day'}>
          {rows.length ? (
            isToday ? (
              <TodayTable actions={actions} asOf={data.asOf} date={date} dayStart={dayStart} onPick={pick} picked={picked} rows={rows} window={window} />
            ) : (
              <PastTable date={date} dayStart={dayStart} onPick={pick} picked={picked} rows={rows} window={window} />
            )
          ) : (
            <EmptyState className="rounded-none border-0" description={isToday ? 'Plix lists no cameras for this account.' : undefined} icon={CctvIcon} title={isToday ? 'No cameras' : 'Nobody wore a camera that day'} />
          )}
        </Panel>
        {picked ? (
          <PersonDay
            actions={actions}
            asOf={data.asOf}
            date={date}
            isToday={isToday}
            // A different person is a different player.
            key={picked.key}
            onPlay={setPlayingId}
            playingId={mayWatch ? playingId : null}
            row={picked}
          />
        ) : null}
      </div>
      {watching?.camera ? (
        <LiveView
          camera={watching.camera}
          commands={commands}
          heardSecondsAgo={secondsSince(watching.camera.lastSeenAt)}
          key={watching.camera.id}
          live={data.live}
          onClose={() => setWatchingId(null)}
          shift={shiftNow(watching)}
        />
      ) : null}
      {matching ? <MatchDialog camera={matching} onClose={() => setMatching(null)} /> : null}
      {commands.question}
    </>
  );
}

function Figures({ rows, recordings, live, cameras, seconds, isToday }: { rows: CameraRow[]; recordings: CameraRecording[]; live: CameraLiveUse; cameras: number; seconds: number; isToday: boolean }) {
  const worn = rows.filter((row) => row.shifts.length);
  const people = new Set(worn.map((row) => row.technicianId ?? rowName(row))).size;
  const who = countWords(people, 'technician');
  const watched = `${Math.floor(live.usedSeconds / 60)} min`;
  const recordingNow = rows.filter((row) => row.camera?.recording);
  return (
    <FigureRow
      figures={
        isToday
          ? [
              { title: 'On shift now', caption: `of ${cameras} ${cameras === 1 ? 'camera' : 'cameras'}`, value: rows.filter((row) => row.camera?.onShift).length },
              { title: 'Recording now', caption: recordingNow.length ? recordingNow.map(rowName).join(', ') : 'Nobody', value: recordingNow.length },
              { title: 'Shift time today', caption: who, value: asHours(seconds) },
              { title: 'Live view today', caption: `of ${live.dailyMinutes} min allowed a day`, value: watched },
            ]
          : [
              { title: 'Cameras worn', caption: cameras ? `of ${cameras}` : undefined, value: new Set(worn.map((row) => row.cameraId)).size },
              { title: 'Shift time', caption: who, value: asHours(seconds) },
              { title: 'Recorded', caption: `${recordings.length} ${recordings.length === 1 ? 'recording' : 'recordings'}`, value: asHours(recordedSeconds(recordings)) },
              { title: 'Live view', caption: `${live.views} ${live.views === 1 ? 'view' : 'views'}, ${live.people} ${live.people === 1 ? 'person' : 'people'}`, value: watched },
            ]
      }
      label="The day at a glance"
    />
  );
}

interface RowActions {
  commands: CameraCommands;
  mayWatch: boolean;
  usedUp: boolean;
  watch: (camera: ConsoleCamera) => void;
  /** Null for somebody who may not say whose camera one is. */
  match: ((camera: ConsoleCamera) => void) | null;
}

interface TableProps {
  rows: CameraRow[];
  picked: CameraRow | null;
  onPick: (row: CameraRow) => void;
  date: string;
  dayStart: string | undefined;
  window: BarWindow;
}

function Who({ row, picked, onPick }: { row: CameraRow; picked: boolean; onPick: (row: CameraRow) => void }) {
  return (
    <button aria-pressed={picked} className="flex min-w-0 items-center gap-3 text-left" onClick={() => onPick(row)} type="button">
      <PersonDisc className={cn('size-[34px] text-xs', picked && 'bg-brand text-brand-foreground')} name={row.personName} />
      <span className="flex min-w-0 flex-col">
        <span className="text-heading font-semibold underline-offset-2 hover:underline">{row.personName ?? 'Nobody named in Plix'}</span>
        <span className="text-muted-foreground text-xs">{row.cameraName}</span>
      </span>
    </button>
  );
}

const TONES = {
  recording: { pill: 'bg-destructive/12 text-destructive', dot: 'bg-destructive' },
  on: { pill: 'bg-[#2c9385]/12 text-[#1a6b60] dark:bg-[#7fd6cb]/12 dark:text-[#7fd6cb]', dot: SHIFT_FILL },
  silent: { pill: 'bg-warning/12 text-warning', dot: 'bg-warning' },
  off: { pill: 'bg-muted text-muted-foreground', dot: 'bg-muted-foreground' },
} as const;

/** The camera as it is, in a word and a line under it. */
function nowOf(row: CameraRow): { tone: keyof typeof TONES; word: string; line: string } {
  const open = shiftNow(row);
  const last = lastShift(row);
  if (row.camera?.recording) return { tone: 'recording', word: 'Recording', line: open ? `On shift since ${shiftStartWords(open)}` : 'On shift' };
  if (row.camera?.onShift) return { tone: 'on', word: 'On shift', line: open ? `Since ${shiftStartWords(open)}` : 'Just now' };
  if (row.camera?.silent) return { tone: 'silent', word: 'Camera silent', line: `Last heard ${formatTime(row.camera.lastSeenAt)}, on shift` };
  return { tone: 'off', word: 'Off shift', line: last?.endedAt ? `Ended ${shiftEndWords(last)}` : 'No shift today' };
}

function Now({ row }: { row: CameraRow }) {
  const { tone, word, line } = nowOf(row);
  return (
    <div className="flex flex-col items-start gap-1">
      <span className={cn('inline-flex items-center gap-2 rounded-full px-2.5 py-0.5 text-[13px] font-semibold whitespace-nowrap', TONES[tone].pill)}>
        <span aria-hidden className={cn('size-2 rounded-full', TONES[tone].dot)} />
        {word}
      </span>
      <span className="text-muted-foreground text-xs">{line}</span>
    </div>
  );
}

const barLabel = (row: CameraRow) => {
  if (!row.shifts.length) return `${rowName(row)}: no shift`;
  const shifts = row.shifts.map((shift) => `${shiftStartWords(shift)} to ${shift.endedAt ? shiftEndWords(shift) : row.camera?.silent ? `${formatTime(shift.lastOnAt)}, silent since` : 'now'}`).join(', then ');
  return `${rowName(row)}: on shift ${shifts}${row.recordings.length ? `, ${row.recordings.length} ${row.recordings.length === 1 ? 'recording' : 'recordings'}` : ''}`;
};

/** Hours on shift, and what they were counted to where nobody saw the end. */
function ShiftTime({ row, dayStart }: { row: CameraRow; dayStart: string | undefined }) {
  if (!row.shifts.length) return <span className="text-muted-foreground">None</span>;
  const last = lastShift(row)!;
  return (
    <span className="flex flex-col items-end">
      <span className="font-mono font-semibold whitespace-nowrap tabular-nums">{asHours(rowSeconds(row, dayStart))}</span>
      {last.endedAt && !shiftEndIsCertain(last) ? <span className="text-muted-foreground text-xs whitespace-nowrap">counted to {formatTime(shiftCountedTo(last))}</span> : null}
    </span>
  );
}

function Heads({ heads }: { heads: { name: ReactNode; right?: boolean; className?: string; label?: string }[] }) {
  return (
    <TableHeader>
      <TableRow className="hover:bg-transparent">
        {heads.map(({ name, right, className, label }, index) => (
          <TableHead aria-label={label} className={cn('px-3.5', right && 'text-right', className)} key={index} scope="col">
            {name}
          </TableHead>
        ))}
      </TableRow>
    </TableHeader>
  );
}

function TodayTable({ rows, picked, onPick, date, dayStart, window, asOf, actions }: TableProps & { asOf: string; actions: RowActions }) {
  return (
    <Table aria-label="Everyone today">
      <Heads
        heads={[
          { name: 'Technician', className: 'w-[19%]' },
          { name: 'Now', className: 'w-[19%]' },
          { name: <DayAxis window={window} />, label: 'The day', className: 'w-[32%]' },
          { name: 'Shift time', right: true },
          { name: 'Battery', right: true },
          { name: <span className="sr-only">Actions</span> },
        ]}
      />
      <TableBody>
        {rows.map((row) => {
          const { camera } = row;
          const open = shiftNow(row);
          const running = camera?.recording && camera.recordingSince ? [{ from: camera.recordingSince, to: asOf }] : [];
          return (
            <TableRow className={cn(row.key === picked?.key && 'bg-accent/60')} key={row.key}>
              <TableCell className="px-3.5">
                <Who onPick={onPick} picked={row.key === picked?.key} row={row} />
              </TableCell>
              <TableCell className="px-3.5">
                <Now row={row} />
              </TableCell>
              <TableCell className="px-3.5">
                <DayBar
                  date={date}
                  label={barLabel(row)}
                  now={asOf}
                  recordings={[...recordingSpans(row.recordings), ...running]}
                  shifts={shiftSpans(row.shifts)}
                  silent={open && camera?.silent ? { from: open.lastOnAt, to: asOf } : null}
                  window={window}
                />
              </TableCell>
              <TableCell className="px-3.5 text-right">
                <ShiftTime dayStart={dayStart} row={row} />
              </TableCell>
              <TableCell className="px-3.5 text-right">{camera ? <Battery camera={camera} /> : null}</TableCell>
              <TableCell className="px-3.5">
                {camera ? (
                  <div className="flex justify-end gap-1">
                    {camera.onShift && actions.mayWatch ? (
                      <Button aria-label={`Watch ${rowName(row)} live`} disabled={actions.usedUp} onClick={() => actions.watch(camera)} size="sm" variant={camera.recording ? 'brand' : 'outline'}>
                        <PlayIcon />
                        Watch
                      </Button>
                    ) : null}
                    <MoreMenu actions={actions} camera={camera} name={rowName(row)} />
                  </div>
                ) : null}
              </TableCell>
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}

function Battery({ camera: { batteryLevel, charging } }: { camera: ConsoleCamera }) {
  if (batteryLevel === null) return <span className="text-muted-foreground">Not known</span>;
  return (
    <span className={cn('inline-flex items-center justify-end gap-1.5 font-mono tabular-nums', batteryLevel < LOW_BATTERY && !charging && 'text-warning font-semibold')}>
      {charging ? <BatteryChargingIcon aria-label="Charging" className="size-4" /> : null}
      {batteryLevel}%
    </span>
  );
}

function MoreMenu({ camera, name, actions: { commands, match } }: { camera: ConsoleCamera; name: string; actions: RowActions }) {
  if (!commands.allowed && !match) return null;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button aria-label={`More for ${name}`} size="icon-sm" variant="ghost">
          <EllipsisIcon />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {commands.allowed
          ? commandsFor(camera).map((command) => (
              <DropdownMenuItem disabled={commands.isAsked(camera, command)} key={command} onSelect={() => commands.ask(camera, command)}>
                {commandLabel(commands, camera, command)}
              </DropdownMenuItem>
            ))
          : null}
        {commands.allowed && match ? <DropdownMenuSeparator /> : null}
        {match ? <DropdownMenuItem onSelect={() => match(camera)}>{camera.technicianId ? 'Change the technician' : 'Match to a technician'}</DropdownMenuItem> : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function PastTable({ rows, picked, onPick, date, dayStart, window }: TableProps) {
  const none = <span className="text-muted-foreground">—</span>;
  return (
    <Table aria-label="Everyone that day">
      <Heads
        heads={[
          { name: 'Technician', className: 'w-[19%]' },
          { name: 'First on' },
          { name: 'Last off', className: 'w-[13%]' },
          { name: <DayAxis window={window} />, label: 'The day', className: 'w-[33%]' },
          { name: 'Shift time', right: true },
          { name: 'Recorded', right: true },
        ]}
      />
      <TableBody>
        {rows.map((row) => {
          const last = lastShift(row);
          return (
            <TableRow className={cn(row.key === picked?.key && 'bg-accent/60')} key={row.key}>
              <TableCell className="px-3.5">
                <Who onPick={onPick} picked={row.key === picked?.key} row={row} />
              </TableCell>
              <TableCell className={cn('px-3.5', !row.shifts[0] || shiftStartIsCertain(row.shifts[0]) ? 'whitespace-nowrap' : undefined)}>{row.shifts[0] ? sentence(shiftStartWords(row.shifts[0])) : none}</TableCell>
              <TableCell className="px-3.5">{last ? (last.endedAt ? sentence(shiftEndWords(last)) : 'Still on') : none}</TableCell>
              <TableCell className="px-3.5">
                <DayBar date={date} label={barLabel(row)} recordings={recordingSpans(row.recordings)} shifts={shiftSpans(row.shifts)} window={window} />
              </TableCell>
              <TableCell className="px-3.5 text-right">
                <ShiftTime dayStart={dayStart} row={row} />
              </TableCell>
              <TableCell className="px-3.5 text-right">
                <span className="flex flex-col items-end">
                  <span className="font-mono font-semibold whitespace-nowrap tabular-nums">{asHours(recordedSeconds(row.recordings))}</span>
                  <span className="text-muted-foreground text-xs whitespace-nowrap">
                    {row.recordings.length} {row.recordings.length === 1 ? 'recording' : 'recordings'}
                  </span>
                </span>
              </TableCell>
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}

const sentence = (words: string) => words.charAt(0).toUpperCase() + words.slice(1);

type Line = { key: string; at: string } & ({ kind: 'shift'; shift: CameraShift } | { kind: 'recording'; recording: CameraRecording } | { kind: 'running'; since: string });
const KIND_WORDS: Record<CameraRecording['kind'], string> = { RECORDING: 'Recording', ESCALATION: 'Escalation', REPORT: 'Report', LIVE: 'Live view kept' };

/** One person's shifts and recordings in the order they happened, and the one being played. */
function PersonDay({
  row,
  date,
  asOf,
  isToday,
  actions,
  playingId,
  onPlay,
}: {
  row: CameraRow;
  date: string;
  asOf: string;
  isToday: boolean;
  actions: RowActions;
  playingId: string | null;
  onPlay: (recordingId: string | null) => void;
}) {
  const player = useRef<RecordingPlayerHandle>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const { camera } = row;
  const lines: Line[] = [
    ...row.shifts.map((shift) => ({ key: shift.id, at: shift.startedAt, kind: 'shift' as const, shift })),
    ...row.recordings.map((recording) => ({ key: recording.id, at: recording.startedAt, kind: 'recording' as const, recording })),
    ...(camera?.recording && camera.recordingSince ? [{ key: 'running', at: camera.recordingSince, kind: 'running' as const, since: camera.recordingSince }] : []),
  ].sort((left, right) => left.at.localeCompare(right.at));
  const recording = row.recordings.find((each) => each.id === playingId) ?? null;
  const name = rowName(row);
  const weekday = new Date(`${date}T00:00:00.000Z`).toLocaleDateString('en-US', { weekday: 'long', timeZone: 'UTC' });

  return (
    <Panel actions={camera ? <CommandButtons camera={camera} commands={actions.commands} /> : undefined} className={PANEL_WITH_TABLE} title={`${name}, ${isToday ? 'today' : weekday}`}>
      {camera?.silent ? (
        <div className="flex items-start gap-3 border-b px-4 py-3 text-sm">
          <TriangleAlertIcon aria-hidden className="text-warning mt-0.5 size-4 shrink-0" />
          <p>
            <strong className="font-semibold">{name}’s camera did not answer.</strong>{' '}
            <span className="text-muted-foreground">
              It was last heard at {formatTime(camera.lastSeenAt)}
              {camera.batteryLevel === null ? '' : ` with ${camera.batteryLevel}% battery`}. Its shift is counted to {formatTime(shiftNow(row)?.lastOnAt)} until it is heard again.
            </span>
          </p>
        </div>
      ) : null}
      <div className="flex flex-wrap">
        <div className={cn('min-w-0', recording || !isToday ? 'flex-[1_1_25rem]' : 'flex-[1_1_100%]')}>
          {lines.length ? (
            <Table aria-label={`${name}’s shifts and recordings`}>
              <Heads heads={[{ name: 'What' }, { name: 'From' }, { name: 'To' }, { name: 'Time', right: true }, { name: <span className="sr-only">Play</span> }]} />
              <TableBody>
                {lines.map((line) => {
                  const shown = lineOf(line, asOf);
                  const chosen = line.kind === 'recording' && line.recording.id === playingId;
                  const from = formatTime(line.at);
                  return (
                    <TableRow className={cn(chosen && 'bg-accent/60')} key={line.key}>
                      <TableCell className="px-3.5">
                        <span className="inline-flex items-center gap-2.5">
                          <span aria-hidden className={cn('size-3.5 shrink-0 rounded-[3px]', line.kind === 'shift' ? SHIFT_FILL : RECORDING_FILL)} />
                          {shown.what}
                        </span>
                      </TableCell>
                      <TableCell className="min-w-24 px-3.5">{shown.from}</TableCell>
                      <TableCell className="min-w-24 px-3.5">{shown.to}</TableCell>
                      <TableCell className="px-3.5 text-right font-mono font-semibold whitespace-nowrap tabular-nums">{shown.time}</TableCell>
                      <TableCell className="px-3.5 text-right">
                        {line.kind === 'recording' && actions.mayWatch ? (
                          <Button
                            aria-label={`${chosen && isPlaying ? 'Pause' : 'Play'} the ${from} recording`}
                            onClick={() => (chosen ? player.current?.toggle() : onPlay(line.recording.id))}
                            size="sm"
                            variant="outline"
                          >
                            {chosen && isPlaying ? <PauseIcon /> : <PlayIcon />}
                            {chosen && isPlaying ? 'Pause' : 'Play'}
                          </Button>
                        ) : line.kind === 'running' && camera && actions.mayWatch ? (
                          <Button disabled={actions.usedUp} onClick={() => actions.watch(camera)} size="sm" variant="outline">
                            <PlayIcon />
                            Watch live
                          </Button>
                        ) : null}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          ) : (
            <p className="text-muted-foreground px-4 py-6 text-sm">No shift and no recording {isToday ? 'yet today' : 'that day'}.</p>
          )}
        </div>
        {recording ? (
          <div className="min-w-0 flex-[1.35_1_30rem] border-t lg:border-t-0 lg:border-l">
            {/* Its own player for each: one never plays on under another's name. */}
            <RecordingPlayer key={recording.id} onPlayingChange={setIsPlaying} recording={recording} ref={player} />
          </div>
        ) : !isToday && row.recordings.length && actions.mayWatch ? (
          <div className="text-muted-foreground flex min-h-48 min-w-0 flex-[1.35_1_30rem] items-center justify-center border-t p-6 text-sm lg:border-t-0 lg:border-l">
            Press play on a recording to watch it here. Your name goes in the audit log.
          </div>
        ) : null}
      </div>
    </Panel>
  );
}

function lineOf(line: Line, asOf: string): { what: string; from: string; to: string; time: string } {
  if (line.kind === 'shift') {
    const { shift } = line;
    return { what: 'Shift', from: sentence(shiftStartWords(shift)), to: shift.endedAt ? sentence(shiftEndWords(shift)) : 'Still on', time: asHours(shiftMinutes(shift) * 60) };
  }
  if (line.kind === 'running') return { what: 'Recording', from: formatTime(line.since), to: 'Still recording', time: asHours(Math.max(0, Date.parse(asOf) - Date.parse(line.since)) / 1_000) };
  const { recording } = line;
  return {
    what: recording.title ?? KIND_WORDS[recording.kind],
    from: formatTime(recording.startedAt),
    to: formatTime(recording.endedAt),
    time: recording.endedAt ? asHours(recordedSeconds([recording])) : '—',
  };
}
