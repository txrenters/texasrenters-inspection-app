/**
 * The office's Plix body cameras in the console (2026-12-30: "we will integrate
 * plix to our console, the live update streaming and almost everything specially
 * the time too", then "we want the time too to compare it with the timesheet we
 * have in the console").
 *
 * Plix keeps no history of shifts. The server reads every camera once a minute
 * and writes down when a shift is seen to start and to end, so a shift's times
 * are right to about a minute, and there are none from before the first read.
 */

/** Plix's own rule: a camera's "on shift" and "recording" count only when it was heard from this recently. */
export const CAMERA_HEARD_WITHIN_MS = 30 * 60 * 1000;

/** Two reads this close together pin a time down; further apart, the page says "between". */
export const SHIFT_TIME_CERTAIN_WITHIN_MS = 5 * 60 * 1000;

/** How far apart a day's camera shift and timesheet may be before the page says so (the approved canvas). */
export const CAMERA_APART_DAY_MINUTES = 15;
/** And a week's. */
export const CAMERA_APART_WEEK_MINUTES = 60;

/**
 * - `NOT_CONFIGURED`: no key on the server.
 * - `WAITING`: a key, and no answer from Plix yet.
 * - `WORKING`: read in the last few minutes.
 * - `FAILING`: Plix has not answered; everything is as of `lastReadAt`.
 */
export type CameraConnectionState = 'NOT_CONFIGURED' | 'WAITING' | 'WORKING' | 'FAILING';

export interface CameraConnection {
  state: CameraConnectionState;
  lastReadAt: string | null;
  /** Why it is failing, in the console's words. */
  problem: string | null;
}

/** A camera as it was at the last read. */
export interface ConsoleCamera {
  id: string;
  name: string;
  /** What a match to a technician is held by: the person Plix names on it, or the camera while it names nobody. */
  holderKey: string;
  /** Who holds it: the matched technician's name, or Plix's name for them. */
  personName: string | null;
  technicianId: string | null;
  /** On shift, and heard from recently enough to say so. */
  onShift: boolean;
  /** A shift is open and the camera has not been heard from in half an hour. */
  silent: boolean;
  recording: boolean;
  /** When the server first saw this recording running. */
  recordingSince: string | null;
  charging: boolean;
  batteryLevel: number | null;
  lastSeenAt: string | null;
}

export interface CameraShift {
  id: string;
  cameraId: string;
  cameraName: string;
  personName: string | null;
  technicianId: string | null;
  startedAt: string;
  /** The last read at which it was not on shift: it started after this. Null when it was on shift at the first read. */
  startedAfter: string | null;
  /** The last time the camera was known to be on shift. */
  lastOnAt: string;
  /** When it was seen to be over; null while it is open. */
  endedAt: string | null;
}

export interface CameraLiveUse {
  /** Seconds watched that day, by everybody. */
  usedSeconds: number;
  views: number;
  people: number;
  /** The office's own ceiling on a day's live view. */
  dailyMinutes: number;
  /** How long one view runs before it asks whether anybody is still watching. */
  viewMinutes: number;
}

/** One Texas day of the cameras, from this app's own records: nothing is asked of Plix to read it. */
export interface CamerasDay {
  date: string;
  /** What the page is right as of: now, or the last read when Plix has stopped answering. */
  asOf: string;
  /** The first day there are shift times for; null when nothing has been read yet. */
  since: string | null;
  connection: CameraConnection;
  cameras: ConsoleCamera[];
  shifts: CameraShift[];
  live: CameraLiveUse;
}

export type CameraRecordingKind = 'RECORDING' | 'ESCALATION' | 'REPORT' | 'LIVE';

export interface CameraRecording {
  id: string;
  cameraId: string | null;
  cameraName: string;
  /** Who Plix files the recording under. */
  personName: string | null;
  title: string | null;
  kind: CameraRecordingKind;
  startedAt: string;
  /** Null while Plix has no end or length for it yet. */
  endedAt: string | null;
  /** The recording's page in Plix, for somebody who signs in there. */
  plixUrl: string | null;
}

export interface CameraRecordingDay {
  date: string;
  recordings: CameraRecording[];
  /** Plix has more that day than were read. */
  more: boolean;
}

export interface CameraTranscriptLine {
  /** Seconds into the recording. */
  at: number;
  text: string;
}

export interface CameraRecordingPlay {
  /** Works for about a quarter of an hour; the page asks again when it stops. */
  videoUrl: string;
  /**
   * - `NONE`: Plix has not written one.
   * - `FAILED`: it has, and it could not be read.
   */
  transcript: CameraTranscriptLine[] | 'NONE' | 'FAILED';
}

export interface CameraLiveView {
  viewId: string;
  /** Null until the camera has started sending; the page asks again. */
  streamUrl: string | null;
  keepEverySeconds: number;
  /** When it stops, unless somebody says they are still watching. */
  endsAt: string;
  /** The same, counted from this answer: a computer's own clock can be minutes wrong. */
  endsInSeconds: number;
}

/** What the player is doing, as Plix wants it reported with every keep-alive. */
export const CAMERA_PLAYBACK_STATES = ['loading', 'playing', 'buffering', 'paused', 'hidden', 'error', 'closed'] as const;
export type CameraPlaybackState = (typeof CAMERA_PLAYBACK_STATES)[number];

export interface CameraPlaybackInput {
  /** Counts up from 1 with every report of one view. */
  sequence: number;
  /** Everything played in this view so far. */
  playedMilliseconds: number;
  state: CameraPlaybackState;
}

export interface CameraKeepInput {
  playback: CameraPlaybackInput;
  /** Set when somebody pressed "Keep watching". */
  stillWatching?: boolean;
}

export const CAMERA_COMMANDS = ['START_SHIFT', 'END_SHIFT', 'START_RECORDING', 'STOP_RECORDING'] as const;
export type CameraCommand = (typeof CAMERA_COMMANDS)[number];

export interface CameraCommandInput {
  command: CameraCommand;
}

/** Plix took the command; the camera has still to do it. */
export interface CameraCommandResult {
  cameraId: string;
  command: CameraCommand;
  requestedAt: string;
}

/** Somebody Plix names on a camera -- or a camera it names nobody on -- not yet matched to a technician. */
export interface CameraToMatch {
  holderKey: string;
  cameraName: string;
  /** As Plix writes it. */
  personName: string | null;
  /** The one technician the name could be short for. */
  suggestedTechnicianId: string | null;
}

export interface CameraMatching {
  toMatch: CameraToMatch[];
  technicians: { id: string; name: string }[];
}

export interface CameraMatchInput {
  holderKey: string;
  technicianId: string;
}

/** The cameras' side of a timesheet: shifts by technician, over a day or a week. */
export interface CameraHours {
  /** The first day there are camera times for; null when nothing has been read yet. */
  since: string | null;
  /** Technicians somebody has matched a camera to, whether they wore it or not. */
  matchedTechnicianIds: string[];
  shifts: (CameraShift & { date: string })[];
}

/** Whether a camera was heard from recently enough to believe its last word. */
export const cameraHeardRecently = (lastSeenAt: string | Date | null, asOf: Date): boolean =>
  lastSeenAt !== null && asOf.getTime() - new Date(lastSeenAt).getTime() <= CAMERA_HEARD_WITHIN_MS;

/** Whether a shift's end is known to a few minutes, rather than "some time while nobody could be asked". */
export const shiftEndIsCertain = (shift: Pick<CameraShift, 'endedAt' | 'lastOnAt'>): boolean =>
  shift.endedAt !== null && Date.parse(shift.endedAt) - Date.parse(shift.lastOnAt) <= SHIFT_TIME_CERTAIN_WITHIN_MS;

/** The same for its start. */
export const shiftStartIsCertain = (shift: Pick<CameraShift, 'startedAt' | 'startedAfter'>): boolean =>
  shift.startedAfter !== null && Date.parse(shift.startedAt) - Date.parse(shift.startedAfter) <= SHIFT_TIME_CERTAIN_WITHIN_MS;

/**
 * Where a shift is counted to: its end when that is known, and otherwise the
 * last time the camera was known to be on. Never further: a silent camera and
 * an unanswered minute add nothing.
 */
export const shiftCountedTo = (shift: Pick<CameraShift, 'endedAt' | 'lastOnAt'>): string =>
  shiftEndIsCertain(shift) ? shift.endedAt! : shift.lastOnAt;

/** The wall clock's minute, so hours added up always match the times shown beside them. */
const minuteOf = (instant: string) => Math.floor(Date.parse(instant) / 60_000);

export const shiftMinutes = (shift: Pick<CameraShift, 'startedAt' | 'endedAt' | 'lastOnAt'>): number =>
  Math.max(0, minuteOf(shiftCountedTo(shift)) - minuteOf(shift.startedAt));

export interface CameraAgainstTimesheet {
  camera: { from: string; to: string; minutes: number } | null;
  timesheet: { from: string; to: string; minutes: number } | null;
  /** Camera less timesheet; null unless there are both. */
  difference: number | null;
  /** Camera on before the first property; negative when it came on after. */
  before: number;
  /** Camera on after the last property; negative when it went off before. */
  after: number;
  /** Camera off between two shifts. */
  breaks: number;
  /** What none of those explain: a timesheet somebody corrected, or a gap in it. */
  other: number;
  /** The camera is still on: the day is not over, so nothing is far apart yet. */
  stillOn: boolean;
  /** More than a quarter of an hour apart, on a day that is over. */
  apart: boolean;
}

/**
 * One technician's day, camera beside timesheet, in whole minutes. The
 * timesheet is the measure and is never changed by this.
 */
export function cameraAgainstTimesheet(
  shifts: readonly Pick<CameraShift, 'startedAt' | 'endedAt' | 'lastOnAt'>[],
  timesheet: { from: string; to: string; seconds: number } | null,
): CameraAgainstTimesheet {
  const inOrder = [...shifts].sort((left, right) => Date.parse(left.startedAt) - Date.parse(right.startedAt));
  const first = inOrder[0];
  const last = inOrder.reduce<string | null>((latest, shift) => {
    const to = shiftCountedTo(shift);
    return latest === null || Date.parse(to) > Date.parse(latest) ? to : latest;
  }, null);
  const camera = first && last ? { from: first.startedAt, to: last, minutes: minutesOn(inOrder) } : null;
  const sheet = timesheet ? { from: timesheet.from, to: timesheet.to, minutes: Math.round(timesheet.seconds / 60) } : null;
  const stillOn = inOrder.some((shift) => shift.endedAt === null);
  if (!camera || !sheet)
    return { camera, timesheet: sheet, difference: null, before: 0, after: 0, breaks: 0, other: 0, stillOn, apart: false };

  const difference = camera.minutes - sheet.minutes;
  const before = minuteOf(sheet.from) - minuteOf(camera.from);
  let after = minuteOf(camera.to) - minuteOf(sheet.to);
  const breaks = minuteOf(camera.to) - minuteOf(camera.from) - camera.minutes;
  let other = difference - before - after + breaks;
  // The timesheet's total is rounded from seconds and its times are not: a
  // minute or two of that would make the parts miss the sum, so the last part
  // carries it. Anything more is a real difference and is said.
  if (Math.abs(other) <= 2) {
    after += other;
    other = 0;
  }
  return {
    camera,
    timesheet: sheet,
    difference,
    before,
    after,
    breaks,
    other,
    stillOn,
    apart: !stillOn && Math.abs(difference) > CAMERA_APART_DAY_MINUTES,
  };
}

/** Minutes on shift, with two cameras worn at once counted once. `shifts` in order of their start. */
function minutesOn(shifts: readonly Pick<CameraShift, 'startedAt' | 'endedAt' | 'lastOnAt'>[]): number {
  let total = 0;
  let countedTo = -Infinity;
  for (const shift of shifts) {
    const from = Math.max(minuteOf(shift.startedAt), countedTo);
    const to = minuteOf(shiftCountedTo(shift));
    if (to > from) total += to - from;
    countedTo = Math.max(countedTo, to);
  }
  return total;
}

/** A name to compare by: Plix writes some with underscores ("Alex_Rivera"). */
export const comparableName = (name: string): string => name.replace(/[_\s]+/g, ' ').trim().toLowerCase();

/** The one technician with exactly this name, or null when nobody or several have it. */
export function technicianNamed<T extends { id: string; name: string }>(name: string | null, technicians: readonly T[]): T | null {
  if (!name || !comparableName(name)) return null;
  const same = technicians.filter((technician) => comparableName(technician.name) === comparableName(name));
  return same.length === 1 ? same[0]! : null;
}

/** "D Whitfield" is offered as Dana Whitfield when only one technician fits: a suggestion, for somebody to confirm. */
export function technicianLike<T extends { id: string; name: string }>(name: string | null, technicians: readonly T[]): T | null {
  const exact = technicianNamed(name, technicians);
  if (exact || !name) return exact;
  const parts = comparableName(name).split(' ');
  const [first, last] = [parts[0] ?? '', parts.length > 1 ? parts[parts.length - 1]! : ''];
  const fits = technicians.filter((technician) => {
    const theirs = comparableName(technician.name).split(' ');
    const theirFirst = theirs[0] ?? '';
    const theirLast = theirs.length > 1 ? theirs[theirs.length - 1]! : '';
    if (!last) return theirFirst === first;
    return theirLast === last && theirFirst.startsWith(first.replace(/\.$/, '').slice(0, 1));
  });
  return fits.length === 1 ? fits[0]! : null;
}

/** The timesheet's side of a week: each technician's hours for each day, Sunday to Saturday. */
export interface TimesheetWeek {
  days: string[];
  technicians: {
    technicianId: string;
    technician: string;
    /** Only the days with time on them. */
    days: Record<string, { arrivedAt: string; leftAt: string; totalSeconds: number }>;
  }[];
}
