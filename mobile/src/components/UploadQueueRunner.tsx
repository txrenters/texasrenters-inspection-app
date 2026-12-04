import { useCallback, useEffect, useRef } from 'react';
import { AppState, type AppStateStatus } from 'react-native';
import { useQueryClient } from '@tanstack/react-query';

import { queryKeys } from '../features/queries';
import { followPowerState, readPowerState } from '../lib/power-state';
import { isCaptureActive, subscribeToCaptureActivity } from '../media/capture-activity';
import { sweepReleasedRecordings } from '../media/recording-cleanup';
import { runRecordingRescueOnce } from '../media/recording-rescue';
import { sendUnsentTakes } from '../media/unsent-takes.phone';
import type { UnsentReason } from '../media/unsent-takes';
import { backgroundUploader } from '../media/background-upload';
import { createDrainLock, platformStartsTransfersNow, uploadsAtOnce } from '../media/upload-slots';
import { subscribeToVideoGate, videoGate } from '../media/video-hold';
import { snapshotsAwaitingUpload, uploadSnapshotNow } from '../media/snapshot-upload';
import { useDemoStore } from '../stores/demo.store';
import { verifyQueries } from '../features/state-consistency';
import { evaluateUploadGate } from '../lib/connectivity';
import { reportError } from '../lib/error-log';
import { reportQueueStalled } from '../lib/work-reports';
import { STILL_SENDING } from '../media/videos-still-sending';
import { repositories } from '../repositories';
import { drainOfflineWrites } from '../repositories/api/offline-writes';
import { sendQueuedWrite } from '../repositories/api/repositories';
import { useNetworkStore } from '../stores/network.store';
import { usePreferencesStore } from '../stores/preferences.store';

const FOREGROUND_QUEUE_INTERVAL_MS = 4_000;
/** How often an open app looks for takes left unsubmitted long enough; see `unsent-takes`. */
const UNSENT_CHECK_INTERVAL_MS = 60_000;
/**
 * Upper bound on back-to-back uploads in one pass.
 *
 * `tick()` also returns true when it *fails* an item, so without a bound a
 * queue that cannot make progress would spin. Deferred items get a future
 * `nextAttemptAt` and drop out on the next pass anyway.
 */
const MAX_DRAIN_PASSES = 25;

/**
 * Photographs handed to `background-upload` at once.
 *
 * One at a time while each upload lived only as long as the app: on an
 * iPhone the photograph in flight carried on after the phone locked and the
 * rest waited for the app to be opened. With the platform's own queue the
 * next few are already handed over when the phone goes into a pocket. It
 * still sends two at a time to our server, so a weak signal is not split
 * further.
 */
const PHOTOS_HANDED_OVER_AT_ONCE = 3;

/** One pass at a time, unless one has run far too long; see `createDrainLock`. One runner per app. */
const drainLock = createDrainLock();
/** Photographs a pass is sending, so a pass started beside a stuck one never sends the same one. */
const claimedPhotos = new Set<string>();

/** What is still on this phone, by job: for the report when the queue had stopped. */
function waitingByJob(): Map<string, { videos: number; photos: number }> {
  const { uploads, snapshots, selectedUserId } = useDemoStore.getState();
  const jobs = new Map<string, { videos: number; photos: number }>();
  const job = (id: string) => {
    let entry = jobs.get(id);
    if (!entry) jobs.set(id, (entry = { videos: 0, photos: 0 }));
    return entry;
  };
  for (const item of uploads)
    if (item.id.startsWith('local-upload-') && item.ownerUserId === selectedUserId && STILL_SENDING.has(item.status))
      job(item.inspectionId).videos += 1;
  for (const snapshot of snapshots ?? [])
    if (snapshot.uploadStatus !== 'UPLOADED' && snapshot.ownerUserId === selectedUserId) job(snapshot.inspectionId).photos += 1;
  return jobs;
}

/**
 * Runs the durable device queues independently of whichever screen is open.
 *
 * Recordings and photographs both. Photographs had no runner at all: the
 * camera sent each one once and a failure ended in a bare catch, so a photo
 * taken in a basement stayed on the handset with nothing anywhere to send it
 * and nothing to say so.
 */
export function UploadQueueRunner() {
  const client = useQueryClient();
  const autoUpload = usePreferencesStore((state) => state.autoUpload);
  const wifiOnlyUploads = usePreferencesStore((state) => state.wifiOnlyUploads);
  // Select primitives, never an object literal: zustand v5 compares with
  // Object.is, so a fresh object each render breaks the snapshot cache and
  // React loops on "getSnapshot should be cached".
  const isOnline = useNetworkStore((state) => state.isOnline);
  const isMetered = useNetworkStore((state) => state.isMetered);
  const allowed = evaluateUploadGate({
    autoUpload,
    wifiOnlyUploads,
    connectivity: { isOnline, isMetered, type: '' },
  }).allowed;

  const flush = useCallback(async () => {
    // Deliberately not gated on AppState: on Android, where JS can keep running
    // for a while after backgrounding, refusing to start the next item just
    // wasted that window. `running` still prevents overlapping drains. The
    // queue itself keeps an iPhone's background transfers for the foreground
    // (`platformStartsTransfersNow`).
    //
    // A fresh recording goes to Cloudflare whole, through the platform, and
    // carries on with the phone locked. Anything else goes in chunks, ordinary
    // requests that stop when the phone is locked, and picks up from
    // Cloudflare's confirmed offset when the app is next open -- with a fresh
    // upload link if the old one lapsed while it waited.
    if (!allowed) return;
    const lease = drainLock.acquire();
    if (!lease) return;
    // The pass before never finished: said once, with what it left waiting.
    if (lease.replacedAfterMs !== undefined)
      reportQueueStalled(waitingByJob(), Math.round(lease.replacedAfterMs / 60_000));
    // The charge, for the video hold: at most one question to the phone a
    // minute, since Android announces it only near its low-battery warning.
    void readPowerState();
    try {
      // Drain, rather than one recording per interval. `tick()` uploads at most
      // one item, so a technician who finished ten rooms used to watch the
      // queue idle for up to four seconds between each — 40 seconds of doing
      // nothing on top of the transfers themselves.
      const drainRecordings = async () => {
        let sent = 0;
        for (let pass = 0; pass < MAX_DRAIN_PASSES; pass += 1) {
          if (!(await repositories.uploads.tick())) break;
          sent += 1;
          // Refresh the list between items so the screen shows each one land,
          // instead of jumping at the end of the whole batch.
          client.setQueryData(queryKeys.uploads, await repositories.uploads.list());
        }
        return sent;
      };
      // Side by side, up to the queue's limit. Each `tick()` takes a recording
      // nobody else holds, and only one that may go beside the others; a drain
      // that finds none stops, and the other carries on.
      const sent = await Promise.all(Array.from({ length: uploadsAtOnce() }, drainRecordings));
      let uploaded = sent.reduce((total, count) => total + count, 0);
      /**
       * Photographs, after the recordings — and drained, not one per tick.
       *
       * A walkthrough video is the evidence an inspection cannot be finished
       * without, so it still goes first when the signal is poor. That ordering
       * is unchanged.
       *
       * What changed is the rate. This sent exactly one photograph per pass, on
       * the reasoning that they are "small and there are more of them". The
       * second half was right and the first was not: nothing downscaled a
       * capture, so each one is three to five megabytes — and at a four-second
       * interval, the twenty-five to thirty photographs of an occupied
       * inspection spent **a hundred seconds doing nothing at all**, on top of
       * the transfers themselves. A technician watching the queue after
       * finishing a property saw it crawl for no reason they could see.
       *
       * The store is still read fresh on every iteration, which is what made
       * the original one-per-pass rule safe: a photograph just marked FAILED
       * carries its backoff and `snapshotsAwaitingUpload` drops it from the
       * next look, so a failing queue walks its list once and stops rather than
       * retrying the same item in a tight loop. `MAX_DRAIN_PASSES` bounds it
       * either way.
       */
      // Claimed before anything is awaited, so two drains never send the same one.
      const drainPhotographs = async () => {
        let sentPhotographs = 0;
        for (let round = 0; round < MAX_DRAIN_PASSES; round += 1) {
          // Photographs wait for a take to end as the recordings do.
          if (isCaptureActive()) break;
          /**
           * And, on an iPhone, for the app to be on screen, as a whole video
           * does (2026-12-04). iOS holds an upload handed to it from the
           * background until it sees fit -- Wi-Fi, a charger -- and the pass
           * waited on it. The ones handed over before the phone was put away
           * carry on as before.
           */
          if (!platformStartsTransfersNow()) break;
          const { snapshots, updateSnapshot } = useDemoStore.getState();
          const due = snapshotsAwaitingUpload(snapshots ?? []).find((snapshot) => !claimedPhotos.has(snapshot.id));
          if (!due) break;
          claimedPhotos.add(due.id);
          try {
            await uploadSnapshotNow(due, { update: updateSnapshot });
          } finally {
            claimedPhotos.delete(due.id);
          }
          sentPhotographs += 1;
          // No uploads-list refresh here. That list is the recordings' alone --
          // no photograph ever appears in it -- so the request it cost after each
          // of an occupied visit's thirty photographs changed nothing on screen.
        }
        return sentPhotographs;
      };
      const photographDrains = backgroundUploader() ? PHOTOS_HANDED_OVER_AT_ONCE : 1;
      const photographs = await Promise.all(Array.from({ length: photographDrains }, drainPhotographs));
      uploaded += photographs.reduce((total, count) => total + count, 0);

      if (!uploaded) return;
      /**
       * An area submitted while its video was uploading waits in the offline
       * queue for exactly this (`RecordingStillUploadingError`). Sent now
       * rather than at the next change of signal, and before the refresh below,
       * so the area the refresh reads back is the one the server has completed.
       */
      await drainOfflineWrites(sendQueuedWrite).catch((error: unknown) => reportError(error, { source: 'offline-drain' }));
      await verifyQueries(client, [
        queryKeys.roomsRoot,
        queryKeys.roomRoot,
        // The area screen's own photo list, which `roomRoot` does not cover.
        // Without it a photograph landed on the server and the screen that
        // gates completion on one went on showing the list it had at open.
        queryKeys.roomPhotosRoot,
        queryKeys.dashboard,
      ]);
    } finally {
      drainLock.release(lease.token);
    }
  }, [allowed, client]);

  useEffect(() => {
    void flush();
    const timer = setInterval(() => void flush(), FOREGROUND_QUEUE_INTERVAL_MS);
    const subscription = AppState.addEventListener('change', (state: AppStateStatus) => {
      if (state === 'active') void flush();
    });
    // The moment a take ends, not up to four seconds later: the technician is
    // walking to the next room, and that walk is the upload's window.
    const unsubscribeCapture = subscribeToCaptureActivity((recording) => {
      if (!recording) void flush();
    });
    // And the moment a held video may go: a charger, Wi-Fi, or "Send now".
    const unsubscribeVideoGate = subscribeToVideoGate(() => {
      if (videoGate().allowed) void flush();
    });
    return () => {
      clearInterval(timer);
      subscription.remove();
      unsubscribeCapture();
      unsubscribeVideoGate();
    };
  }, [flush]);

  // Low Power Mode and the charger, as the phone announces them; read by the
  // video hold here and by the location task.
  useEffect(() => followPowerState(), []);

  // Recordings already handed to the server, from before they were deleted on
  // hand-over; see `recording-cleanup`. Once a launch, after the store loads.
  const hydrated = useDemoStore((state) => state.hasHydrated);
  useEffect(() => {
    if (hydrated) sweepReleasedRecordings();
  }, [hydrated]);

  // Takes the phone filmed and then lost track of, sent when their job is in
  // progress for this technician; see `recording-rescue`. Once a launch, once
  // someone is signed in and the phone has a connection to ask the server.
  const signedIn = useDemoStore((state) => Boolean(state.selectedUserId));
  const online = useNetworkStore((state) => state.isResolved && state.isOnline);
  useEffect(() => {
    if (hydrated && signedIn && online) void runRecordingRescueOnce();
  }, [hydrated, signedIn, online]);

  /**
   * Takes filmed and left unsubmitted, queued on their own (`unsent-takes`):
   * all of them when the technician leaves the app and once a launch, the rest
   * when they are old enough. No signal needed -- they only join the queue.
   */
  const launchChecked = useRef(false);
  useEffect(() => {
    if (!hydrated || !signedIn) return;
    const send = (reason: UnsentReason) => {
      if (!sendUnsentTakes({ reason })) return;
      void flush();
      void verifyQueries(client, [queryKeys.roomsRoot, queryKeys.roomRoot, queryKeys.dashboard]);
    };
    // A take still waiting when the app was closed: nobody is reviewing it now.
    if (!launchChecked.current) {
      launchChecked.current = true;
      send('launch');
    }
    const timer = setInterval(() => send('waited'), UNSENT_CHECK_INTERVAL_MS);
    const subscription = AppState.addEventListener('change', (state: AppStateStatus) => {
      if (state === 'background') send('left-app');
      else if (state === 'active') send('waited');
    });
    return () => {
      clearInterval(timer);
      subscription.remove();
    };
  }, [hydrated, signedIn, client, flush]);

  return null;
}
