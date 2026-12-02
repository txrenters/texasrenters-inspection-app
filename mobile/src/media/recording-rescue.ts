import type { LocalMedia, VideoRecordingType } from '../domain/models';
import { MAX_RECORDING_SECONDS, RECORDING_VIDEO_BITRATE } from '../capture/recording-limit';
import { buildRecordingDraft, RECORDINGS_FOLDER } from './local-recordings';

/**
 * Recordings this phone filmed and then lost track of (2026-12-02).
 *
 * A walkthrough is moved into `Documents/inspection-recordings/<inspection>/<room>/`
 * the moment the camera stops, but the phone only lists it -- a media record
 * and an upload -- when Submit is pressed on the review screen. Until then the
 * one thing pointing at the file is the single draft slot, and the next take
 * replaces the slot without deleting the file. The launch sweep only walks the
 * records, so such a file is never deleted and never sent. Nothing in the app
 * shows it, and Diagnostics' "retained" figure is summed from the records.
 *
 * On 2026-11-30 a whole move-in walk never reached the server and the phone
 * showed every area Not started. If any of it is still in
 * those folders, this is what sends it.
 *
 * Narrow on purpose, because the same folders also hold years of leftovers:
 * until 2026-10-06 a sent walkthrough was never deleted, so most old files
 * there are copies of videos the server already has.
 *
 * - Only a job that is IN_PROGRESS and assigned to the technician signed in --
 *   a job the office reopened for exactly this, or one still being walked.
 *   Anything else is left on the phone and said once.
 * - Only a take at least `RESCUE_AFTER_MS` old, so a walk in progress today is
 *   never touched: a take the technician has not submitted yet is theirs.
 * - Only an area the job still has.
 * - The largest take in an area becomes its walkthrough when the server has
 *   no video for that area; every other take goes as an extra clip. Nothing a
 *   technician filmed is hidden or thrown away.
 * - Nothing is deleted here. A sent take is freed the usual way, once the
 *   server reports it arrived.
 *
 * Each job it sends for, and the leftovers it does not, are written to the
 * error log with the job's id, so the console's Error log says what was found.
 */
export const RESCUE_AFTER_MS = 12 * 60 * 60_000;

/** Labelled on the Uploads tab, so a technician knows where the extra item came from. */
export const RECOVERED_LABEL = 'Recovered recording';

/** A video file found in the recordings folder. */
export type FoundRecording = {
  uri: string;
  /** `<inspection>/<room>/<file>`: the part of the address that survives an app update. */
  path: string;
  inspectionId: string;
  roomId: string;
  sizeBytes: number;
  /** When the take was made, from its name; the file's own time when the name has none. */
  recordedAtMs: number | null;
};

/**
 * The take's own time, from the name `persistRecording` gives it:
 * `recording-<epoch ms>-<rand>.<ext>`.
 */
export function recordedAtFromName(name: string): number | null {
  const match = /^recording-(\d{12,14})-/.exec(name);
  return match ? Number(match[1]) : null;
}

/**
 * Where a recording sits inside the recordings folder, or null for a file
 * outside it.
 *
 * Compared by this rather than by the whole address: on an iPhone the app's
 * Documents folder can move when the app is updated, so a record written
 * before an update holds an address that no longer exists, for the same file.
 */
export function recordingPath(uri: string): string | null {
  if (!uri) return null;
  const marker = `/${RECORDINGS_FOLDER}/`;
  const at = uri.indexOf(marker);
  if (at < 0) return null;
  const rest = uri.slice(at + marker.length);
  try {
    return decodeURIComponent(rest);
  } catch {
    return rest;
  }
}

/** Splits a path into its job, area and file, or null when it is not three parts deep. */
export function pathParts(path: string): { inspectionId: string; roomId: string; name: string } | null {
  const parts = path.split('/');
  if (parts.length !== 3 || parts.some((part) => !part)) return null;
  const [inspectionId, roomId, name] = parts as [string, string, string];
  return { inspectionId, roomId, name };
}

/** The files no media record and no draft on this phone points at. */
export function unlistedRecordings(
  found: readonly FoundRecording[],
  referencedUris: readonly (string | null | undefined)[],
): FoundRecording[] {
  const known = new Set(
    referencedUris.map((uri) => recordingPath(uri ?? '')).filter((path): path is string => Boolean(path)),
  );
  return found.filter((file) => !known.has(file.path));
}

/** Old enough that nobody is still deciding about it: see `RESCUE_AFTER_MS`. */
export function oldEnough(file: Pick<FoundRecording, 'recordedAtMs'>, now: number): boolean {
  return file.recordedAtMs !== null && now - file.recordedAtMs >= RESCUE_AFTER_MS;
}

/**
 * How long a take of this size lasts, at the bitrate the camera records at.
 *
 * Only an estimate -- the file says nothing more without decoding it -- and
 * only a claim the upload carries. Cloudflare's own limit is fixed, not taken
 * from this, and an older take filmed at a higher bitrate reads longer than it
 * was, which is the safe side of the server's 1..1800 s check.
 */
export function estimatedSeconds(sizeBytes: number): number {
  const bytesPerSecond = RECORDING_VIDEO_BITRATE / 8 + 24_000;
  const seconds = Math.round(Math.max(0, sizeBytes) / bytesPerSecond);
  return Math.min(Math.max(MAX_RECORDING_SECONDS, 1), Math.max(1, seconds));
}

/** What to send for one area: the largest take as its walkthrough only when the server has none. */
export function planArea(
  files: readonly FoundRecording[],
  serverHasVideo: boolean,
): { file: FoundRecording; recordingType: VideoRecordingType }[] {
  return [...files]
    .sort((left, right) => right.sizeBytes - left.sizeBytes || left.path.localeCompare(right.path))
    .map((file, index) => ({
      file,
      recordingType: index === 0 && !serverHasVideo ? 'PRIMARY_AREA' : 'ADDITIONAL_ISSUE',
    }));
}

/** The media record a recovered take is listed under, exactly as a submitted take would be. */
export function recoveredMedia(input: {
  file: FoundRecording;
  recordingType: VideoRecordingType;
  ownerUserId: string;
  roomName?: string;
  id: string;
}): LocalMedia {
  const draft = buildRecordingDraft({
    ownerUserId: input.ownerUserId,
    inspectionId: input.file.inspectionId,
    roomId: input.file.roomId,
    uri: input.file.uri,
    durationSeconds: estimatedSeconds(input.file.sizeBytes),
    sizeBytes: input.file.sizeBytes,
    recordingType: input.recordingType,
  });
  return {
    ...draft,
    id: input.id,
    // The take's own time, so the server dates the video, and its photos, to
    // when it was filmed rather than to the day it was found.
    recordedAt: new Date(input.file.recordedAtMs ?? Date.now()).toISOString(),
    roomName: input.roomName,
    ...(input.recordingType === 'ADDITIONAL_ISSUE'
      ? { label: RECOVERED_LABEL, category: 'OTHER' as const }
      : {}),
  };
}

export type RescueDependencies = {
  now: () => number;
  /** The signed-in technician, or null. */
  userId: () => string | null;
  /** Every media record's and the draft's file address on this phone. */
  referencedUris: () => (string | null | undefined)[];
  listFiles: () => FoundRecording[];
  /**
   * The ids of the jobs IN_PROGRESS for the technician signed in, as the
   * server lists them now. One request, whatever the folders hold. Throws when
   * the server could not be asked -- no signal -- and then nothing is decided
   * this launch.
   */
  jobsInProgress: () => Promise<string[]>;
  /** The job's areas; throws when they cannot be read. */
  rooms: (inspectionId: string) => Promise<{ id: string; name: string }[]>;
  /** Whether the server already has a video for the area; throws when it cannot say. */
  serverHasVideo: (roomId: string) => Promise<boolean>;
  /** Lists the take and queues it, as Submit on the review screen does. */
  send: (media: LocalMedia) => Promise<void>;
  report: (message: string, inspectionId?: string) => Promise<void>;
  /** Paths already said to be left alone, so a leftover is said once, not every launch. */
  readNoted: () => Promise<string[]>;
  writeNoted: (paths: string[]) => Promise<void>;
  newId: () => string;
};

export type RescueOutcome = {
  sent: { inspectionId: string; primary: number; extra: number; bytes: number }[];
  /** Takes left on the phone: their job is not in progress for this technician, or the area is gone. */
  leftAlone: number;
  /** Jobs that could not be read this time and are tried again on the next launch. */
  retryLater: string[];
};

const megabytes = (bytes: number) => `${Math.round(bytes / (1024 * 1024)).toLocaleString('en-US')} MB`;

function groupBy<T>(items: readonly T[], key: (item: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) groups.set(key(item), [...(groups.get(key(item)) ?? []), item]);
  return groups;
}

function filmedOn(files: readonly FoundRecording[]): string {
  const days = [
    ...new Set(
      files
        .map((file) => (file.recordedAtMs === null ? null : new Date(file.recordedAtMs).toISOString().slice(0, 10)))
        .filter((day): day is string => Boolean(day)),
    ),
  ].sort();
  return days.length ? days.join(', ') : 'an unknown day';
}

/** Finds the takes this phone lost track of and sends the ones it may; see the top of this file. */
export async function rescueUnlistedRecordings(deps: RescueDependencies): Promise<RescueOutcome> {
  const outcome: RescueOutcome = { sent: [], leftAlone: 0, retryLater: [] };
  const userId = deps.userId();
  if (!userId) return outcome;
  const now = deps.now();
  const unlisted = unlistedRecordings(deps.listFiles(), deps.referencedUris()).filter((file) =>
    oldEnough(file, now),
  );
  if (!unlisted.length) return outcome;

  let inProgress: Set<string>;
  try {
    inProgress = new Set(await deps.jobsInProgress());
  } catch {
    // No signal: a recovered walk must never be written off because of a
    // moment without coverage. Everything waits for the next launch.
    outcome.retryLater.push(...new Set(unlisted.map((file) => file.inspectionId)));
    return outcome;
  }

  const leftAlone: FoundRecording[] = [];
  for (const [inspectionId, files] of groupBy(unlisted, (file) => file.inspectionId)) {
    if (!inProgress.has(inspectionId)) {
      leftAlone.push(...files);
      continue;
    }
    let rooms: { id: string; name: string }[];
    try {
      rooms = await deps.rooms(inspectionId);
    } catch {
      outcome.retryLater.push(inspectionId);
      continue;
    }

    const plans: { file: FoundRecording; recordingType: VideoRecordingType; roomName: string }[] = [];
    let unreadable = false;
    for (const [roomId, roomFiles] of groupBy(files, (file) => file.roomId)) {
      const room = rooms.find((candidate) => candidate.id === roomId);
      if (!room) {
        leftAlone.push(...roomFiles);
        continue;
      }
      let serverHasVideo: boolean;
      try {
        serverHasVideo = await deps.serverHasVideo(roomId);
      } catch {
        unreadable = true;
        break;
      }
      for (const plan of planArea(roomFiles, serverHasVideo)) plans.push({ ...plan, roomName: room.name });
    }
    // All of a job or none of it: a walkthrough must not be claimed for an
    // area whose server state was never read.
    if (unreadable) {
      outcome.retryLater.push(inspectionId);
      continue;
    }
    if (!plans.length) continue;

    let primary = 0;
    let extra = 0;
    let bytes = 0;
    for (const plan of plans) {
      await deps.send(
        recoveredMedia({
          file: plan.file,
          recordingType: plan.recordingType,
          ownerUserId: userId,
          roomName: plan.roomName,
          id: deps.newId(),
        }),
      );
      if (plan.recordingType === 'PRIMARY_AREA') primary += 1;
      else extra += 1;
      bytes += plan.file.sizeBytes;
    }
    outcome.sent.push({ inspectionId, primary, extra, bytes });
    await deps.report(
      `Recovered ${plans.length} recording${plans.length === 1 ? '' : 's'} this phone had lost track of ` +
        `(${megabytes(bytes)}, filmed ${filmedOn(plans.map((plan) => plan.file))}) and queued them: ` +
        `${primary} as an area's walkthrough, ${extra} as an extra clip.`,
      inspectionId,
    );
  }

  outcome.leftAlone = leftAlone.length;
  const noted = new Set(await deps.readNoted());
  const fresh = leftAlone.filter((file) => !noted.has(file.path));
  if (fresh.length) {
    const jobs = [...new Set(fresh.map((file) => file.inspectionId))];
    await deps.report(
      `Found ${fresh.length} recording${fresh.length === 1 ? '' : 's'} this phone had lost track of ` +
        `(${megabytes(fresh.reduce((total, file) => total + file.sizeBytes, 0))}) for ${jobs.length} ` +
        `job${jobs.length === 1 ? '' : 's'} not in progress for this technician, left on the phone: ` +
        `${jobs.slice(0, 8).join(', ')}${jobs.length > 8 ? ', …' : ''}.`,
      jobs.length === 1 ? jobs[0] : undefined,
    );
    await deps.writeNoted([...noted, ...fresh.map((file) => file.path)]);
  }
  return outcome;
}

/** Once a launch: the folders do not change while the app runs, except by this. */
let started = false;

/**
 * The phone's own wiring of `rescueUnlistedRecordings`. Imported lazily so the
 * rules above can be tested without a phone.
 */
export async function runRecordingRescueOnce(): Promise<RescueOutcome | null> {
  if (started) return null;
  started = true;
  try {
    const { phoneRescueDependencies } = await import('./recording-rescue.phone');
    const outcome = await rescueUnlistedRecordings(phoneRescueDependencies());
    // A job that could not be read is tried again on the next launch, and so
    // is this whole pass when the job list itself could not be read.
    return outcome;
  } catch {
    return null;
  }
}

/** For tests only. */
export function resetRecordingRescueForTests() {
  started = false;
}
