import { ApiConnectionError, ApiRefusalError, SessionExpiredError, peekApiRecord } from '../../storage/offline-record-cache';
import { reportDroppedWrites, type DroppedWrite } from '../../lib/work-reports';
import { roomRecordingStillUploading } from '../../media/room-recording-upload';
import { flushRoomSnapshotsNow } from '../../media/room-snapshot-flush';
import {
  drainQueue,
  enqueueMutation,
  readQueue,
  removeMutation,
  type DroppedBecause,
  type QueuedMutation,
} from '../../storage/mutation-queue';
import { noteCountRefusal } from '../../storage/count-refusals';
import { noteStockRefusal } from '../../storage/stock-refusals';
import { noteAskRefusal } from '../../storage/truck-ask-refusals';
import { noteWriteRefusal } from '../../storage/write-refusals';
import { useNetworkStore } from '../../stores/network.store';
import type { PendingSlip } from '../../utils/job-stock';
import type { PendingAsk } from '../../utils/truck-stock';
import type { PendingCount } from '../../utils/truck-count';

/** Why a write is being held, in the only terms a technician can act on. */
export type HeldReason =
  /** The device could not reach us. Working offline; it goes when signal does. */
  | 'offline'
  /** Signal is fine — we did not take it. Nothing to go looking for. */
  | 'server'
  /** An area's submission, waiting for its video to finish uploading. */
  | 'upload';

/**
 * A write that was held rather than lost.
 *
 * Distinct from the connection error it replaces so a screen can say the work
 * is kept rather than that it failed — those are different things to be told
 * while standing in somebody's basement.
 *
 * `reason` is the difference between "go and find signal" and "signal is fine,
 * this one is ours": the app told a technician on full bars that their work
 * would send "when you are back", which sends them hunting for a network that
 * was never the problem. `OfflineBanner` keys off the same connectivity flag,
 * so an `offline` hold agrees with what is already on screen and a `server`
 * hold no longer contradicts a banner that is not showing.
 */
export class QueuedOfflineError extends Error {
  readonly reason: HeldReason;

  // Defaulted, unlike `ApiConnectionError`'s: that one decides whether a write
  // is held at all, so leaving it out has to be impossible. This one only
  // picks the wording, `queueOnConnectionFailure` always passes it, and the
  // basement is the case a test constructing one by hand means.
  constructor(reason: HeldReason = 'offline') {
    super(
      reason === 'offline'
        ? 'Saved on this device. It will send when you are back on a network.'
        : reason === 'upload'
          ? 'Saved on this device. It is submitted as soon as its video finishes uploading.'
          : 'Saved on this device. The TexasRenters server has not taken it yet — it will keep trying.',
    );
    this.name = 'QueuedOfflineError';
    this.reason = reason;
  }
}

/**
 * An area's submission that has to wait for its video.
 *
 * A move-in or move-out area is completed on its walkthrough, and the server
 * takes the completion only once the walkthrough has arrived. Submit Evidence
 * opens while the video is still uploading -- "queued counts as settled", so a
 * technician leaving a property is never held on a transfer -- and the
 * submission was then refused, put back, and alerted: "A confirmed uploaded
 * video is required before completing this room." The error log, 2026-10-01:
 * one technician, five times in half an hour, for an area that was fine.
 *
 * It is not a refusal. The video is on its way from this phone, and the same
 * request is accepted when it lands, so the submission is held like one with
 * no signal: saved, shown as submitted, and sent when the upload finishes.
 */
export class RecordingStillUploadingError extends Error {
  constructor() {
    super('This area’s video is still uploading.');
    this.name = 'RecordingStillUploadingError';
  }
}

/**
 * Whether a refused completion is only early: the server wants the area's
 * evidence, and this phone is still sending its walkthrough.
 *
 * Asked after the refusal, not instead of the request. An occupied area with a
 * photograph is accepted whatever its video is doing, and a held submission
 * would have kept it from the job's own submission for nothing.
 */
export function completionWaitsForRecording(error: unknown, roomId: string) {
  return (
    error instanceof ApiRefusalError &&
    (error.code === 'ROOM_VIDEO_REQUIRED' || error.code === 'ROOM_EVIDENCE_REQUIRED') &&
    roomRecordingStillUploading(roomId)
  );
}

/** Hold the write and say why, or let the failure through to the technician. */
export type HoldDecision = { hold: false } | { hold: true; reason: HeldReason };

/**
 * What actually counts as "we could not be reached".
 *
 * This used to be `error instanceof ApiConnectionError`, which is every 5xx as
 * well — so an online phone talking to an API that was up and throwing 500s
 * was told its work would send "when you are back on a network", and the entry
 * was replayed against an answer that was never going to change. That is the
 * case this function's predecessor argued against in its own comment about
 * 4xx, and a repeatable 500 has the same property: it is worse, because a
 * refusal at least fails in front of the technician, while a held write fails
 * eight drains later with nobody watching.
 *
 * The line is whether the request could still land unchanged:
 *
 * - `transport` — nothing left the handset. Held, and it really is offline.
 * - `unavailable` — 502/503/504. The edge answered because it could not reach
 *   the app, so the request was never processed; a deploy is thirty seconds of
 *   this and holding is what makes it invisible. Held, but not as "offline".
 * - `timeout` — held either way. We cannot tell a crawling connection from a
 *   hung endpoint, and the two possible mistakes are not equal: hold a hung
 *   endpoint's write and it is retried a bounded number of times, surface a
 *   weak signal's and a technician loses work in exactly the basement the
 *   queue exists for. Connectivity picks the wording only, never whether the
 *   work is kept, so the store being up to a probe-interval stale is harmless.
 * - `fault` — a 500 the app produced itself. It received the request and chose
 *   that answer, and may choose it again for this payload forever. Surfaced,
 *   so the technician sees it now, the office's error log gets it, and nothing
 *   quietly throws the work away later.
 *
 * Anything that is not an `ApiConnectionError` is a 4xx or a schema failure —
 * the server refusing the request — and has always been surfaced here.
 */
export function classifyWriteFailure(error: unknown, isOnline: boolean): HoldDecision {
  // Waiting on this phone's own upload, which the connection has nothing to do
  // with: see `RecordingStillUploadingError`.
  if (error instanceof RecordingStillUploadingError) return { hold: true, reason: 'upload' };
  if (!(error instanceof ApiConnectionError)) return { hold: false };
  switch (error.reason) {
    case 'transport':
      return { hold: true, reason: 'offline' };
    case 'unavailable':
      return { hold: true, reason: 'server' };
    case 'timeout':
      return { hold: true, reason: isOnline ? 'server' : 'offline' };
    case 'fault':
      return { hold: false };
  }
}

/**
 * Sends a write, holding it for later if it could still land unchanged.
 *
 * See `classifyWriteFailure` for which failures those are. A held write throws
 * `QueuedOfflineError`, which every caller treats as a success it must mirror
 * into the offline cache; a surfaced one throws the server's own error, which
 * they let through so the screen rolls back to what was really stored.
 */
export async function queueOnConnectionFailure<T>(
  entry: { id: string; kind: string; payload: Record<string, unknown> },
  send: () => Promise<T>,
): Promise<T> {
  try {
    return await send();
  } catch (error) {
    // The app's own definition of online: NetInfo probes `/api/v1/health`, so
    // this already means "can we reach the backend" rather than "is there a
    // radio". Read here rather than through a hook — this runs in a repository.
    const held = classifyWriteFailure(error, useNetworkStore.getState().isOnline);
    if (!held.hold) throw error;
    await enqueueMutation(entry);
    throw new QueuedOfflineError(held.reason);
  }
}

/**
 * Sends a write that must survive the app being closed while it is in flight.
 *
 * `queueOnConnectionFailure` keeps a write only once its send has *failed*. A
 * send still waiting for its reply when the app is swiped away has not failed
 * -- it is simply gone, and nothing on the next launch knows it was ever made.
 * That is how a started job came back asking to be started again (the office,
 * 2026-09-29): Start job answers on the tap, so a technician can close the app
 * a second later, before the request has landed.
 *
 * So the entry is written to the queue *before* the send and removed after the
 * reply. Closed mid-flight, it is still there, and the launch drain sends it.
 * A held failure keeps it, like `queueOnConnectionFailure`; a refusal removes
 * it and is thrown, so the screen can say so. Only for writes whose replay is
 * harmless -- the drain may send it again while this send is still out.
 */
export async function sendSavedFirst<T>(
  entry: { id: string; kind: string; payload: Record<string, unknown> },
  send: () => Promise<T>,
): Promise<T> {
  // The copy saved here, so the reply removes this one and never a newer one.
  const queuedAt = (await enqueueMutation(entry)).find((saved) => saved.id === entry.id)?.queuedAt;
  try {
    const result = await send();
    await removeMutation(entry.id, queuedAt);
    return result;
  } catch (error) {
    const held = keptOnFault(entry.kind, error) ? ({ hold: true, reason: 'server' } as const) : classifyWriteFailure(error, useNetworkStore.getState().isOnline);
    if (!held.hold) {
      await removeMutation(entry.id, queuedAt);
      throw error;
    }
    throw new QueuedOfflineError(held.reason);
  }
}

/** The kind a job's stock slip is queued under. */
export const JOB_STOCK_KIND = 'job-stock';
/**
 * The key a stock slip is queued under: one a slip, never one a job. A slip
 * adds to what was taken rather than setting it, so a second one must not
 * replace the first in the queue.
 */
export const jobStockEntryId = (clientRequestId: string) => `stock-slip:${clientRequestId}`;

const isPendingSlip = (payload: Record<string, unknown>): payload is Record<string, unknown> & PendingSlip =>
  typeof payload.inspectionId === 'string' &&
  typeof payload.placeId === 'string' &&
  typeof payload.clientRequestId === 'string' &&
  (payload.kind === 'WITHDRAWAL' || payload.kind === 'RETURN') &&
  Array.isArray(payload.lines) &&
  Array.isArray(payload.named);

/**
 * The stock slips recorded on this phone that the server has not confirmed,
 * for one job (every job's, for My truck), oldest first. Read so the truck's
 * numbers and the job's list already count them, whether the signal went or
 * the app was closed.
 */
export async function savedJobStockSlips(inspectionId?: string): Promise<PendingSlip[]> {
  const slips: PendingSlip[] = [];
  for (const entry of await readQueue()) {
    if (entry.kind !== JOB_STOCK_KIND || !isPendingSlip(entry.payload) || (inspectionId !== undefined && entry.payload.inspectionId !== inspectionId)) continue;
    const { inspectionId: job, kind, placeId, lines, clientRequestId, named } = entry.payload;
    slips.push({ inspectionId: job, kind, placeId, lines, clientRequestId, named, queuedAt: entry.queuedAt });
  }
  return slips;
}

/** The kind an ask for more is queued under (2026-11-24). One an ask: an ask adds, it does not set. */
export const TRUCK_ASK_KIND = 'truck-ask';
export const truckAskEntryId = (clientRequestId: string) => `truck-ask:${clientRequestId}`;

/**
 * A stock slip or an ask answered with a 500 (2026-12-14) is kept and sent
 * again, not refused. The server may have saved it before it failed, and the
 * slip's own key makes a second send answer with what the first made -- so
 * deleting it said "Not recorded" for stock that was off the truck. A 4xx is
 * still a refusal; every other kind is as `classifyWriteFailure` says.
 */
const keptOnFault = (kind: string, error: unknown) =>
  (kind === JOB_STOCK_KIND || kind === TRUCK_ASK_KIND) && error instanceof ApiConnectionError && error.reason === 'fault';

const isPendingAsk = (payload: Record<string, unknown>): payload is Record<string, unknown> & PendingAsk =>
  typeof payload.placeId === 'string' && typeof payload.placeName === 'string' && typeof payload.clientRequestId === 'string' && Array.isArray(payload.lines) && Array.isArray(payload.named);

/** The asks made on this phone that the server has not confirmed, oldest first. */
export async function savedTruckAsks(): Promise<PendingAsk[]> {
  const asks: PendingAsk[] = [];
  for (const entry of await readQueue()) {
    if (entry.kind !== TRUCK_ASK_KIND || !isPendingAsk(entry.payload)) continue;
    const { placeId, placeName, lines, note, clientRequestId, named } = entry.payload;
    asks.push({ placeId, placeName, lines, note: typeof note === 'string' ? note : null, clientRequestId, named, queuedAt: entry.queuedAt });
  }
  return asks;
}

/** The kind a truck count's numbers are queued under. */
export const TRUCK_COUNT_KIND = 'truck-count';
/**
 * The key a truck count is queued under: one a count. What is counted is set,
 * not added, and each save carries every number so far, so a newer save
 * replaces the older one in the queue and nothing is lost by it.
 */
export const truckCountEntryId = (countId: string) => `truck-count:${countId}`;

const isPendingCount = (payload: Record<string, unknown>): payload is Record<string, unknown> & PendingCount =>
  typeof payload.countId === 'string' && typeof payload.title === 'string' && typeof payload.handIn === 'boolean' && Array.isArray(payload.lines);

/** What this phone has counted for a count and the server has not confirmed, or null. */
export async function savedTruckCount(countId: string): Promise<PendingCount | null> {
  for (const entry of await readQueue()) {
    if (entry.kind !== TRUCK_COUNT_KIND || !isPendingCount(entry.payload) || entry.payload.countId !== countId) continue;
    const { title, lines, handIn, found } = entry.payload;
    return { countId, title, lines, handIn, ...(Array.isArray(found) && found.length ? { found } : {}), queuedAt: entry.queuedAt };
  }
  return null;
}

/** The key a job's saved start is queued under. */
export const jobStartEntryId = (inspectionId: string) => `start:${inspectionId}`;

/**
 * The starts saved on this phone that the server has not confirmed, by job.
 *
 * Read so a job started here reads as started everywhere on the phone -- the
 * job screen, the list -- until the server says so itself, whether the app was
 * closed in between or the signal went.
 */
export async function savedServicesReports(): Promise<Map<string, unknown>> {
  const reports = new Map<string, unknown>();
  for (const entry of await readQueue())
    if (entry.kind === 'job-services' && entry.payload.inspectionId && entry.payload.servicesReport)
      reports.set(String(entry.payload.inspectionId), entry.payload.servicesReport);
  return reports;
}

export async function savedJobStarts(): Promise<Map<string, string>> {
  const starts = new Map<string, string>();
  for (const entry of await readQueue()) {
    if (entry.kind !== 'job-start') continue;
    const inspectionId = String(entry.payload.inspectionId ?? '');
    const startedAt = String(entry.payload.startedAt ?? '');
    if (inspectionId && startedAt) starts.set(inspectionId, startedAt);
  }
  return starts;
}

/**
 * The areas submitted on this phone that the server has not confirmed yet.
 *
 * Submit Evidence goes back the moment it is pressed (the office, 2026-09-30:
 * "when I click the submit, it should not wait on the server"), and the area's
 * photographs and its completion are sent behind it -- saved first, so a closed
 * app or a lost signal sends them later. Until the server has it, every read of
 * the area says submitted, as the technician saw it.
 */
export async function savedRoomCompletions(): Promise<Set<string>> {
  const rooms = new Set<string>();
  for (const [roomId, state] of await savedRoomStates()) if (state === 'COMPLETED') rooms.add(roomId);
  return rooms;
}

/**
 * The checklist answers saved on this phone for one area and not yet
 * confirmed, by item: the assessment each will send. One per item, because an
 * answer saved again replaces the one before it in the queue.
 */
export async function savedChecklistAnswers(roomId: string): Promise<Map<string, Record<string, unknown>>> {
  const answers = new Map<string, Record<string, unknown>>();
  for (const entry of await readQueue()) {
    if (entry.kind !== 'checklist-assessment' || String(entry.payload.roomId) !== roomId) continue;
    const { itemId, ...rest } = entry.payload;
    if (!itemId) continue;
    const assessment = { ...rest };
    delete assessment.roomId;
    answers.set(String(itemId), assessment);
  }
  return answers;
}

/** What the technician last did to an area here that the server has not confirmed. */
export type SavedRoomState = 'COMPLETED' | 'REOPENED';

/**
 * Each area's last saved submission or Change Evidence, in the order they were
 * made: the queue is replayed in that order, so the last one is what the
 * server will end up with.
 */
export async function savedRoomStates(): Promise<Map<string, SavedRoomState>> {
  const states = new Map<string, SavedRoomState>();
  for (const entry of await readQueue()) {
    const roomId = entry.payload.roomId ? String(entry.payload.roomId) : null;
    if (!roomId) continue;
    if (entry.kind === 'room-complete') states.set(roomId, 'COMPLETED');
    else if (entry.kind === 'room-reopen') states.set(roomId, 'REOPENED');
  }
  return states;
}

/**
 * Areas as the technician left them. One whose submission is saved here reads
 * as completed, and one reopened by Change Evidence reads as not submitted.
 * Only a state the server has not reached yet is changed -- a skipped area, or
 * one the server already agrees about, keeps the server's answer.
 *
 * Except a submission waiting on the area's own video (`stillSending`): that
 * one keeps the server's answer too, so the area reads "Uploading" rather than
 * "Completed". The server completes such an area only once the video arrives,
 * and End job is refused until it has. Reading it as completed showed Moses
 * "15 of 15 areas" on a move-out whose last three videos had not left his phone
 * (2026-10-12), and End job failed with no hint that they were still sending.
 */
export function withRoomStatesSaved<Room extends { id: string; completionStatus: string }>(
  rooms: readonly Room[],
  states: ReadonlyMap<string, SavedRoomState>,
  stillSending: (roomId: string) => boolean = () => false,
): Room[] {
  if (!states.size) return [...rooms];
  return rooms.map((room) => {
    const state = states.get(room.id);
    if (
      state === 'COMPLETED' &&
      room.completionStatus !== 'COMPLETED' &&
      room.completionStatus !== 'SKIPPED' &&
      !stillSending(room.id)
    )
      return { ...room, completionStatus: 'COMPLETED' } as Room;
    if (state === 'REOPENED' && room.completionStatus === 'COMPLETED')
      return { ...room, completionStatus: 'NOT_STARTED' } as Room;
    return room;
  });
}

/** Areas with their saved submissions only: see `withRoomStatesSaved`. */
export function withCompletionsSaved<Room extends { id: string; completionStatus: string }>(
  rooms: readonly Room[],
  saved: ReadonlySet<string>,
): Room[] {
  return withRoomStatesSaved(rooms, new Map([...saved].map((id) => [id, 'COMPLETED' as const])));
}

/**
 * How each queued kind is replayed.
 *
 * Written out rather than closing over the repository, so adding a queued
 * write means adding a line here and being forced to think about whether
 * replaying it twice is safe.
 */
const SENDERS: Record<string, (payload: Record<string, unknown>, send: Sender) => Promise<unknown>> =
  {
    'room-note': (payload, send) =>
      send(
        `/api/v1/technician/rooms/${encodeURIComponent(String(payload.roomId))}/note`,
        'PATCH',
        { note: payload.note },
      ),
    'room-skip': (payload, send) =>
      send(`/api/v1/technician/rooms/${encodeURIComponent(String(payload.roomId))}/skip`, 'POST', {
        reason: payload.reason,
      }),
    // Safe to replay: the route upserts on (area, item), so a duplicate writes
    // the same assessment rather than stacking a second opinion.
    'checklist-assessment': (payload, send) =>
      send(
        `/api/v1/technician/rooms/${encodeURIComponent(String(payload.roomId))}/checklist/${encodeURIComponent(String(payload.itemId))}`,
        'PUT',
        {
          isClean: payload.isClean ?? null,
          isUndamaged: payload.isUndamaged ?? null,
          isWorking: payload.isWorking ?? null,
          comment: payload.comment ?? null,
          // A queued HVAC reading is the same shape as any other assessment.
          // Omitted here it would replay as an empty answer, quietly erasing a
          // measurement the technician took while offline.
          numericValue: payload.numericValue ?? null,
          textValue: payload.textValue ?? null,
        },
      ),
    /**
     * Sends the area's photographs first, then completes it.
     *
     * The order is the whole entry. `completeRoom` is refused by the server
     * unless it can count evidence, and on an occupied area that evidence is a
     * photograph sitting in a different queue — this one is drained by
     * `ConnectivitySync` when the signal returns, the photographs by
     * `UploadQueueRunner` on its own four-second timer, and nothing sequences
     * the two. Flushing here rather than hoping they interleave is what makes a
     * completion held in a basement actually land.
     *
     * Safe to replay: completing sets COMPLETED and a timestamp, so a duplicate
     * writes the same row. `flushRoomSnapshotsNow` is safe to repeat too — an
     * uploaded snapshot is no longer owed, and the idempotency key resolves a
     * re-sent one to the same photograph.
     *
     * Refused because the area's video is still uploading from this phone, it
     * waits for the upload rather than being dropped: see
     * `RecordingStillUploadingError`.
     */
    'room-complete': async (payload, send) => {
      const roomId = String(payload.roomId);
      await flushRoomSnapshotsNow(roomId);
      try {
        return await send(`/api/v1/technician/rooms/${encodeURIComponent(roomId)}/complete`, 'POST', {});
      } catch (error) {
        if (completionWaitsForRecording(error, roomId)) throw new RecordingStillUploadingError();
        throw error;
      }
    },
    /**
     * Start job, saved when it was pressed (`sendSavedFirst`).
     *
     * Safe to replay: the server answers a job already started with the job,
     * and keeps the first start. Sent with the time it was pressed, so a start
     * that lands on the next launch still counts the job from the tap. Queued
     * ahead of the job's checklist, which the server takes only once the job is
     * started, and the drain keeps that order.
     */
    'job-start': (payload, send) =>
      send(
        `/api/v1/technician/inspections/${encodeURIComponent(String(payload.inspectionId))}/start`,
        'POST',
        { startedAt: payload.startedAt },
      ),
    /**
     * Change Evidence: a submitted area back to work.
     *
     * Safe to replay: the server answers an area that is not completed as it
     * is. Queued after the area's own submission when that has not gone yet, so
     * the server completes it and then reopens it, as the technician did.
     */
    'room-reopen': (payload, send) =>
      send(`/api/v1/technician/rooms/${encodeURIComponent(String(payload.roomId))}/reopen`, 'POST', {}),
    /**
     * The photographs new evidence replaced.
     *
     * Safe to replay: a photograph already removed is simply not found again.
     * Queued behind the new photograph's capture but not behind its upload --
     * the old ones are named, so the order the two arrive in does not matter.
     */
    'room-replace-evidence': (payload, send) =>
      send(
        `/api/v1/technician/rooms/${encodeURIComponent(String(payload.roomId))}/evidence/replace`,
        'POST',
        { photoKeys: payload.photoKeys ?? [], photoIds: payload.photoIds ?? [] },
      ),
    /**
     * The job's checklist as it stood when the signal went.
     *
     * Safe to replay: the route stores the checklist as sent, so a duplicate
     * writes the same answers. Queued under one id per job
     * (`services:<jobId>`), so a morning of ticks in a basement collapses to
     * the last state rather than replaying twenty of them in order.
     */
    'job-services': (payload, send) =>
      send(
        `/api/v1/technician/inspections/${encodeURIComponent(String(payload.inspectionId))}/services`,
        'PATCH',
        { servicesReport: payload.servicesReport },
      ),
    /**
     * Nobody let the technician in.
     *
     * Safe to replay: it writes the same submission and the same reason. The
     * server refuses it for a job already submitted, which is a 4xx and so is
     * dropped from the queue rather than retried forever.
     */
    'job-no-access': (payload, send) =>
      send(
        `/api/v1/technician/inspections/${encodeURIComponent(String(payload.inspectionId))}/no-access`,
        'POST',
        { reason: payload.reason },
      ),
    /**
     * What a technician took from the truck for a job, or put back (2026-11-19).
     *
     * Safe to replay: the slip carries its own key and the server records a
     * key once, so a second send answers with what the first made. It is the
     * one queued write that adds rather than sets, which is why its entry id
     * is the slip's and not the job's.
     *
     * A refusal here has nobody watching: the truck did not hold that many by
     * the time it arrived, or the job was taken off this technician. The queue
     * drops it, so the reason is written down first and the job's Materials
     * screen says it was not recorded.
     */
    [JOB_STOCK_KIND]: async (payload, send) => {
      try {
        await send(`/api/v1/technician/inspections/${encodeURIComponent(String(payload.inspectionId))}/stock`, 'POST', {
          kind: payload.kind,
          placeId: payload.placeId,
          lines: payload.lines,
          clientRequestId: payload.clientRequestId,
        });
      } catch (error) {
        if (!(error instanceof ApiConnectionError) && isPendingSlip(payload))
          await noteStockRefusal({
            clientRequestId: payload.clientRequestId,
            inspectionId: payload.inspectionId,
            kind: payload.kind,
            named: payload.named,
            reason: error instanceof Error && error.message ? error.message : 'The office could not record it.',
            at: new Date().toISOString(),
          });
        throw error;
      }
    },
    /**
     * What a technician counted in a truck (2026-11-19).
     *
     * Safe to replay: each line says whether it is the first or the second
     * count of that line, and the server writes nothing for a send that no
     * longer matches, answering as it would the first time.
     *
     * A refusal here has nobody watching: the office cancelled the count, or
     * gave the truck to somebody else. The queue drops it, so the reason is
     * written down first and the home screen says the count was not taken.
     */
    [TRUCK_COUNT_KIND]: async (payload, send) => {
      try {
        // What was found and not listed (2026-11-24) goes with the lines; an older phone's entry has none.
        await send(`/api/v1/technician/stock-counts/${encodeURIComponent(String(payload.countId))}`, 'POST', {
          lines: payload.lines,
          handIn: payload.handIn,
          ...(Array.isArray(payload.found) && payload.found.length ? { found: payload.found } : {}),
        });
      } catch (error) {
        if (!(error instanceof ApiConnectionError) && isPendingCount(payload))
          await noteCountRefusal({ countId: payload.countId, title: payload.title, reason: error instanceof Error && error.message ? error.message : 'The office could not take the count.', at: new Date().toISOString() });
        throw error;
      }
    },
    /**
     * An ask for more for a truck (2026-11-24). Safe to replay: it carries its
     * own key, and the server asks a key once. A refusal has nobody watching
     * (five asks already waiting, or the technician was taken off the truck),
     * so the reason is written down first and My truck says it was not sent.
     */
    [TRUCK_ASK_KIND]: async (payload, send) => {
      try {
        await send('/api/v1/technician/truck/asks', 'POST', { placeId: payload.placeId, lines: payload.lines, note: payload.note ?? null, clientRequestId: payload.clientRequestId });
      } catch (error) {
        if (!(error instanceof ApiConnectionError) && isPendingAsk(payload))
          await noteAskRefusal({
            clientRequestId: payload.clientRequestId,
            placeName: payload.placeName,
            named: payload.named,
            reason: error instanceof Error && error.message ? error.message : 'The office could not take the ask.',
            at: new Date().toISOString(),
          });
        throw error;
      }
    },
    // Safe to replay: the server keeps the first confirmation's timestamp, so a
    // duplicate cannot rewrite when the technician actually read the summary.
    'room-confirm-summary': (payload, send) =>
      send(
        `/api/v1/technician/rooms/${encodeURIComponent(String(payload.roomId))}/confirm-summary`,
        'POST',
        {},
      ),
  };

type Sender = (path: string, method: string, body: unknown) => Promise<unknown>;

/**
 * Whether a failed replay is worth another go.
 *
 * The old enqueue rule, moved to the side it was always right for. Held here,
 * there is no technician to correct anything and no screen to fail in front
 * of, so the only question left is whether the entry could ever be accepted —
 * and every `ApiConnectionError`, a 500 included, could be. Anything else is a
 * refusal: a job already submitted, an area that no longer exists, a body the
 * route will not take. `job-no-access` documents exactly this, and until now
 * the drain retried those eight times instead of dropping them.
 *
 * A 500 that keeps coming is still bounded — `QUEUE_ENTRY_MAX_ATTEMPTS` ends
 * it — and outlasting a bad deploy is worth more than the attempts it spends.
 */
const isWorthReplaying = (error: unknown) => error instanceof ApiConnectionError;

/**
 * An entry held back for a reason that is not a failure: an area whose video is
 * still uploading, or one queued behind it for the same area.
 */
const isWaiting = (error: unknown) => error instanceof RecordingStillUploadingError;

/**
 * The phone's sign-in was not taken, so nothing held was even looked at: the
 * drain stops and keeps all of it (`drainQueue`). The next request any screen
 * makes sends the technician to sign in, and the queue goes after that.
 */
const isSignedOut = (error: unknown) => error instanceof SessionExpiredError;

/** Kinds with a refusal record and a screen of their own: see each sender above. */
const KEPT_ELSEWHERE = new Set([JOB_STOCK_KIND, TRUCK_COUNT_KIND, TRUCK_ASK_KIND]);

const idOf = (value: unknown) => (typeof value === 'string' && value ? value : null);

/**
 * A held write the drain let go of, written down and reported (2026-12-02).
 *
 * Refused -- a Start job after Jobber completed the job, a Submit Evidence for
 * an area that is gone -- or out of attempts. Either way the work is not on
 * the server, and the queue had dropped it without a word. The job screen
 * says so until the technician has read it (`write-refusals`), and the
 * office's Error log gets the job and area.
 *
 * An area's writes carry only the area. Its job is read from the area as this
 * phone last stored it, so the report names the visit too. Returned for the
 * drain to report, all of a job's together (`reportDroppedWrites`).
 */
async function noteDroppedWrite(entry: QueuedMutation, error: unknown, because: DroppedBecause): Promise<DroppedWrite> {
  const roomId = idOf(entry.payload.roomId);
  const room = roomId ? ((await peekApiRecord(`room:${roomId}`)) as { inspectionId?: unknown; name?: unknown } | undefined) : undefined;
  const inspectionId = idOf(entry.payload.inspectionId) ?? idOf(room?.inspectionId);
  const gaveUp = because === 'gave-up';
  const said = error instanceof Error && error.message ? error.message : null;
  const reason = gaveUp
    ? `The phone tried ${entry.attempts + 1} times and could not get it to TexasRenters${said ? `: ${said}` : '.'}`
    : (said ?? 'TexasRenters did not take it.');
  const dropped: DroppedWrite = {
    kind: entry.kind,
    inspectionId,
    roomId,
    gaveUp,
    reason,
    ...(error instanceof ApiRefusalError ? { status: error.status, code: error.code } : {}),
  };
  if (KEPT_ELSEWHERE.has(entry.kind)) {
    // Out of tries, a slip or an ask was dropped without a word (2026-12-14): said where its refusals are, until it is read.
    if (gaveUp) await noteStockGaveUp(entry);
    return dropped;
  }
  try {
    await noteWriteRefusal({
      id: entry.id,
      kind: entry.kind,
      inspectionId,
      roomId,
      roomName: typeof room?.name === 'string' ? room.name : null,
      gaveUp,
      reason,
      at: new Date().toISOString(),
    });
  } catch {
    // Storage refused. The office's report still goes.
  }
  return dropped;
}

/** A slip or an ask the phone stopped trying to send: written where a refusal of it would be. */
async function noteStockGaveUp(entry: QueuedMutation): Promise<void> {
  const tries = entry.attempts + 1;
  const at = new Date().toISOString();
  try {
    if (entry.kind === JOB_STOCK_KIND && isPendingSlip(entry.payload)) {
      const { clientRequestId, inspectionId, kind, named } = entry.payload;
      await noteStockRefusal({ clientRequestId, inspectionId, kind, named, reason: `The phone tried ${tries} times and could not send it. If it is not in the job's list, record it again.`, at });
    } else if (entry.kind === TRUCK_ASK_KIND && isPendingAsk(entry.payload)) {
      const { clientRequestId, placeName, named } = entry.payload;
      await noteAskRefusal({ clientRequestId, placeName, named, reason: `The phone tried ${tries} times and could not send it. If it is not in My asks, ask again.`, at });
    }
  } catch {
    // Storage refused. The office's report still goes.
  }
}

/** Kinds whose screens show what is on a truck: a drain that sends or lets go of one tells them (2026-12-14). */
const STOCK_KINDS = new Set([JOB_STOCK_KIND, TRUCK_ASK_KIND]);
const stockListeners = new Set<() => void>();

/**
 * Told after a drain sent, or let go of, a stock slip or an ask. The drain
 * runs with nobody watching -- the signal came back, an upload finished -- so
 * the truck's numbers, the job's list and any refusal are read again then,
 * not when the technician next pulls to refresh.
 */
export function subscribeToStockQueue(listener: () => void): () => void {
  stockListeners.add(listener);
  return () => stockListeners.delete(listener);
}

let draining: Promise<{ sent: number; remaining: number }> | null = null;

/**
 * Replays what is waiting. Returns how many went out and how many remain.
 *
 * One drain at a time, shared by whoever asks: the connection coming back and
 * an upload finishing can both ask at once, and two passes over the same
 * entries send each of them twice.
 *
 * An area waiting on its video is passed over, not counted as a failure: it
 * keeps its attempts, the rest of the queue still goes, and so do other areas.
 * What comes after it *for the same area* waits with it -- a Change Evidence
 * sent before the submission it undoes would leave the area submitted.
 */
export function drainOfflineWrites(send: Sender) {
  draining ??= (async () => {
    const waitingRooms = new Set<string>();
    const dropped: DroppedWrite[] = [];
    let stockMoved = false;
    try {
      return await drainQueue(
        async (entry: QueuedMutation) => {
          const sender = SENDERS[entry.kind];
          // An unknown kind is from a build that no longer exists. Treating it as
          // sent drops it, which is better than retrying something nothing can
          // handle until it burns through its attempts.
          if (!sender) return;
          const roomId = entry.payload.roomId ? String(entry.payload.roomId) : null;
          if (roomId && waitingRooms.has(roomId)) throw new RecordingStillUploadingError();
          try {
            await sender(entry.payload, send);
            if (STOCK_KINDS.has(entry.kind)) stockMoved = true;
          } catch (error) {
            if (roomId && isWaiting(error)) waitingRooms.add(roomId);
            throw error;
          }
        },
        isWorthReplaying,
        isWaiting,
        async (entry, error, because) => {
          if (STOCK_KINDS.has(entry.kind)) stockMoved = true;
          dropped.push(await noteDroppedWrite(entry, error, because));
        },
        isSignedOut,
      );
    } finally {
      // Once, after the pass: a job Jobber closed is one report, not forty.
      reportDroppedWrites(dropped);
      if (stockMoved)
        stockListeners.forEach((listener) => {
          try {
            listener();
          } catch {
            // A screen's refresh is never the reason the drain fails.
          }
        });
    }
  })().finally(() => {
    draining = null;
  });
  return draining;
}

export { readQueue as readOfflineWrites };

/**
 * Drops a held write that a later successful one has overtaken.
 *
 * The checklist is one document keyed `services:<job>`, so a queued copy is the
 * whole report as it stood when the signal went. Reconnect, answer two more
 * registers online, and the drain would then replay that old document over the
 * top -- putting the job back to the state it was in underground and losing
 * everything answered since. A write that has been superseded is not owed.
 */
export const dropQueuedWrite = (id: string) => removeMutation(id).then(() => undefined);
