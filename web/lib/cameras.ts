'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  shiftCountedTo,
  shiftEndIsCertain,
  shiftMinutes,
  shiftStartIsCertain,
  type CameraAgainstTimesheet,
  type CameraCommand,
  type CameraCommandResult,
  type CameraHours,
  type CameraKeepInput,
  type CameraLiveView,
  type CameraMatchInput,
  type CameraMatching,
  type CameraPlaybackInput,
  type CameraRecording,
  type CameraRecordingDay,
  type CameraRecordingPlay,
  type CameraShift,
  type CamerasDay,
  type ConsoleCamera,
} from '@texasrenters/shared';

import { api } from './api';
import { businessDateTimeValue, businessToday } from './clock';
import { formatTime } from './format';
import { asHours } from './timesheet-queries';

/**
 * The office's Plix body cameras (2026-12-30).
 *
 * The day and the hours are this app's own records: leaving a page open asks
 * Plix nothing. The recordings' list is Plix's, and the server keeps it a few
 * minutes for everybody. Only a live view and a recording being opened are
 * calls of their own, each one somebody's click.
 */

const BASE = '/api/v1/admin/cameras';
/** The server reads the cameras once a minute; asked twice in one, the page is never much behind it. */
const TODAY_AGAIN_MS = 30_000;
const RECORDINGS_AGAIN_MS = 5 * 60_000;

export const cameraKeys = {
  all: ['admin', 'cameras'] as const,
  day: (date: string) => ['admin', 'cameras', 'day', date] as const,
  hours: (date: string, span: 'day' | 'week') => ['admin', 'cameras', 'hours', span, date] as const,
  recordings: (date: string) => ['admin', 'cameras', 'recordings', date] as const,
  matching: ['admin', 'cameras', 'matching'] as const,
};

export const useCamerasDay = (date: string, enabled = true) =>
  useQuery({
    queryKey: cameraKeys.day(date),
    queryFn: ({ signal }) => api<CamerasDay>(`${BASE}/day?date=${date}`, { signal }),
    enabled,
    staleTime: 0,
    refetchInterval: date === businessToday() ? TODAY_AGAIN_MS : false,
  });

export const useCameraRecordings = (date: string, enabled = true) =>
  useQuery({
    queryKey: cameraKeys.recordings(date),
    queryFn: ({ signal }) => api<CameraRecordingDay>(`${BASE}/recordings?date=${date}`, { signal }),
    enabled,
    refetchInterval: date === businessToday() ? RECORDINGS_AGAIN_MS : false,
  });

export const useCameraHours = (date: string, span: 'day' | 'week', enabled = true) =>
  useQuery({
    queryKey: cameraKeys.hours(date, span),
    queryFn: ({ signal }) => api<CameraHours>(`${BASE}/hours?${new URLSearchParams({ date, span }).toString()}`, { signal }),
    enabled,
    refetchInterval: date === businessToday() ? 2 * TODAY_AGAIN_MS : false,
  });

export const useCameraMatching = (enabled = true) =>
  useQuery({
    queryKey: cameraKeys.matching,
    queryFn: ({ signal }) => api<CameraMatching>(`${BASE}/matching`, { signal }),
    enabled,
  });

export function useMatchCamera() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: CameraMatchInput) => api<CameraMatching>(`${BASE}/matching`, { method: 'POST', body: JSON.stringify(input) }),
    // The names and the hours beside the timesheet all follow from it.
    onSuccess: () => client.invalidateQueries({ queryKey: cameraKeys.all }),
  });
}

export const useCameraCommand = () =>
  useMutation({
    mutationFn: ({ cameraId, command }: { cameraId: string; command: CameraCommand }) =>
      api<CameraCommandResult>(`${BASE}/${cameraId}/command`, { method: 'POST', body: JSON.stringify({ command }) }),
  });

export const playRecording = (recordingId: string) =>
  api<CameraRecordingPlay>(`${BASE}/recordings/play`, { method: 'POST', body: JSON.stringify({ recordingId }) });

export const startLiveView = (cameraId: string) => api<CameraLiveView>(`${BASE}/${cameraId}/live`, { method: 'POST' });
export const keepLiveView = (viewId: string, input: CameraKeepInput) =>
  api<CameraLiveView>(`${BASE}/live/${viewId}/keep`, { method: 'POST', body: JSON.stringify(input) });
/** `keepalive`: still sent when the tab is closing. The server stops the view itself if even that does not arrive. */
export const stopLiveView = (viewId: string, playback?: CameraPlaybackInput) =>
  api<{ stopped: true }>(`${BASE}/live/${viewId}/stop`, { method: 'POST', body: JSON.stringify(playback ? { playback } : {}), keepalive: true });

// ---------------------------------------------------------------------------
// One row a camera and whoever wore it
// ---------------------------------------------------------------------------

export interface CameraRow {
  key: string;
  cameraId: string | null;
  cameraName: string;
  personName: string | null;
  technicianId: string | null;
  /** The camera as it is now, in this person's hands; null on another day, or once it was handed on. */
  camera: ConsoleCamera | null;
  shifts: CameraShift[];
  recordings: CameraRecording[];
}

export const rowName = (row: Pick<CameraRow, 'personName' | 'cameraName'>) => row.personName ?? row.cameraName;

/** A few minutes either side: Plix's times for a recording and this app's for the shift are not read together. */
const NEAR_MS = 5 * 60_000;

/**
 * Today, every camera there is, and anybody who wore one and handed it on. On
 * another day, only who wore one -- or was recorded, which Plix has from
 * before there were any shift times.
 */
export function cameraRows(day: CamerasDay, recordings: readonly CameraRecording[], isToday: boolean): CameraRow[] {
  const rows = new Map<string, CameraRow>();
  const holder = (of: { technicianId: string | null; personName: string | null }) => of.technicianId ?? of.personName ?? '';
  const rowFor = (of: Pick<CameraRow, 'cameraId' | 'cameraName' | 'personName' | 'technicianId'>) => {
    const key = `${of.cameraId ?? of.cameraName}|${holder(of)}`;
    const row = rows.get(key) ?? { key, cameraId: of.cameraId, cameraName: of.cameraName, personName: of.personName, technicianId: of.technicianId, camera: null, shifts: [], recordings: [] };
    rows.set(key, row);
    return row;
  };
  if (isToday) for (const camera of day.cameras) rowFor({ ...camera, cameraId: camera.id, cameraName: camera.name }).camera = camera;
  for (const shift of day.shifts) rowFor(shift).shifts.push(shift);
  for (const recording of recordings) {
    const on = [...rows.values()].filter((row) => row.cameraId !== null && row.cameraId === recording.cameraId);
    const at = Date.parse(recording.startedAt);
    const row =
      on.find((each) => each.shifts.some((shift) => at >= Date.parse(shift.startedAt) - NEAR_MS && at <= Date.parse(shiftCountedTo(shift)) + NEAR_MS)) ??
      on.find((each) => each.personName !== null && each.personName === recording.personName) ??
      on[0] ??
      rowFor({ ...recording, technicianId: null });
    row.recordings.push(recording);
  }
  const rank = (row: CameraRow) => (row.camera?.recording ? 0 : row.camera?.onShift ? 1 : row.camera?.silent ? 2 : row.shifts.length ? 3 : 4);
  return [...rows.values()].sort((left, right) => rank(left) - rank(right) || rowName(left).localeCompare(rowName(right)) || left.cameraName.localeCompare(right.cameraName));
}

/** Seconds on shift that day. A shift still open from the evening before counts from midnight. */
export const rowSeconds = (row: Pick<CameraRow, 'shifts'>, dayStart: string | undefined) =>
  row.shifts.reduce((sum, shift) => sum + shiftMinutes(dayStart && shift.startedAt < dayStart ? { ...shift, startedAt: dayStart } : shift), 0) * 60;

export const recordedSeconds = (recordings: readonly Pick<CameraRecording, 'startedAt' | 'endedAt'>[]) =>
  recordings.reduce((sum, each) => sum + (each.endedAt ? (Date.parse(each.endedAt) - Date.parse(each.startedAt)) / 1_000 : 0), 0);

/** "8:02 AM", or as much as is known of a start nobody saw. */
export function shiftStartWords(shift: Pick<CameraShift, 'startedAt' | 'startedAfter'>): string {
  if (shiftStartIsCertain(shift)) return formatTime(shift.startedAt);
  return shift.startedAfter ? `between ${formatTime(shift.startedAfter)} and ${formatTime(shift.startedAt)}` : `before ${formatTime(shift.startedAt)}`;
}

/** The end of one that is over. */
export const shiftEndWords = (shift: Pick<CameraShift, 'endedAt' | 'lastOnAt'>): string =>
  shift.endedAt === null || shiftEndIsCertain(shift) ? formatTime(shift.endedAt) : `between ${formatTime(shift.lastOnAt)} and ${formatTime(shift.endedAt)}`;

/** "20 seconds ago", in steps nobody has to watch change. */
export function agoWords(seconds: number): string {
  const whole = Math.max(0, seconds);
  if (whole < 10) return 'just now';
  if (whole < 60) return `${Math.floor(whole / 10) * 10} seconds ago`;
  const minutes = Math.floor(whole / 60);
  if (minutes < 60) return minutes === 1 ? 'a minute ago' : `${minutes} minutes ago`;
  const hours = Math.floor(minutes / 60);
  return hours === 1 ? 'an hour ago' : `${hours} hours ago`;
}

const WORDS = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten'];
/** "Four technicians", as a caption opens. */
export const countWords = (count: number, one: string, many = `${one}s`) => `${WORDS[count] ?? count} ${count === 1 ? one : many}`;

// ---------------------------------------------------------------------------
// Along a day
// ---------------------------------------------------------------------------

/** Minutes into a Texas day, held to it. */
export function minutesInto(date: string, instant: string | Date): number {
  const [day, time] = businessDateTimeValue(instant).split('T') as [string, string];
  if (day !== date) return day < date ? 0 : 1_440;
  return Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));
}

export interface Span {
  from: string;
  to: string;
}

/** 7 AM to 7 PM, as drawn, and wider on a day that started earlier or ran later. */
export function barWindow(date: string, spans: readonly Span[]): { from: number; to: number } {
  let [from, to] = [7, 19];
  for (const span of spans) {
    from = Math.min(from, Math.floor(minutesInto(date, span.from) / 60));
    to = Math.max(to, Math.ceil(minutesInto(date, span.to) / 60));
  }
  return { from, to };
}

export const shiftSpans = (shifts: readonly CameraShift[]): Span[] => shifts.map((shift) => ({ from: shift.startedAt, to: shiftCountedTo(shift) }));

// ---------------------------------------------------------------------------
// Beside the timesheet
// ---------------------------------------------------------------------------

/** "39m longer": the camera, measured against the timesheet. */
export function differenceWords(difference: number): string {
  if (difference === 0) return 'Same';
  return `${asHours(Math.abs(difference) * 60)} ${difference > 0 ? 'longer' : 'shorter'}`;
}

/** Where a difference comes from: before the first property, after the last, a break of the camera's. */
export function differenceParts({ before, after, breaks, other, apart }: Pick<CameraAgainstTimesheet, 'before' | 'after' | 'breaks' | 'other' | 'apart'>): string {
  const m = (minutes: number) => asHours(Math.abs(minutes) * 60);
  const parts: string[] = [];
  if (breaks > 0) parts.push(`${m(breaks)} camera break`);
  if (breaks > 0 && before > 0 && after > 0) parts.push(`${m(before + after)} either side`);
  else {
    if (before > 0) parts.push(apart ? `${m(before)} before the first property` : `${m(before)} before`);
    if (before < 0) parts.push(`on ${m(before)} after arriving`);
    if (after > 0) parts.push(apart && before > 0 ? `${m(after)} after the last` : apart ? `${m(after)} after the last property` : `${m(after)} after`);
    if (after < 0) parts.push(`off ${m(after)} before leaving`);
  }
  if (other) parts.push(`${m(other)} its times do not explain`);
  return parts.join(', ');
}
