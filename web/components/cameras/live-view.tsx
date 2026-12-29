'use client';

import { useQueryClient } from '@tanstack/react-query';
import type { CameraLiveUse, CameraPlaybackInput, CameraPlaybackState, CameraShift, ConsoleCamera } from '@texasrenters/shared';
import type Hls from 'hls.js';
import { MaximizeIcon, TriangleAlertIcon, Volume2Icon, VolumeXIcon, XIcon } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';

import { CommandButtons, type CameraCommands } from '@/components/cameras/camera-commands';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { Spinner } from '@/components/ui/spinner';
import { ApiError } from '@/lib/api';
import { agoWords, cameraKeys, keepLiveView, shiftStartWords, startLiveView, stopLiveView } from '@/lib/cameras';
import { formatTime } from '@/lib/format';
import { asHours } from '@/lib/timesheet-queries';
import { useNow } from '@/lib/use-now';

/**
 * Watching one camera live (2026-12-30).
 *
 * The server decides how long: this page says every half minute that somebody
 * is here and what the player is doing, asks "still watching?" when the server
 * is about to call time, and stops the view on the way out. Nothing here can
 * make it run longer than the server allows.
 */

/** The question goes up this long before time is called. */
const ASK_BEFORE_SECONDS = 30;
/** A camera that has sent no picture by now is off, or out of signal. */
const PICTURE_WITHIN_MS = 60_000;
/** Plix lets go of a view nobody has spoken for in ninety seconds. */
const LOST_AFTER_MS = 85_000;
const TRY_AGAIN_MS = 5_000;

type Over = { code: string; message: string };

/** Refusals that end a view; anything else -- a lost connection, Plix busy -- is tried again. */
const endsIt = (error: unknown): error is ApiError => error instanceof ApiError && [400, 401, 403, 404, 409, 410, 422].includes(error.status);
const NOBODY: Over = { code: 'NOBODY_WATCHING', message: 'Nobody said they were still watching.' };
const NO_ANSWER: Over = { code: 'CAMERA_DID_NOT_ANSWER', message: '' };

function useLiveSession(cameraId: string, attempt: number, playback: RefObject<Playback>) {
  const client = useQueryClient();
  const [streamUrl, setStreamUrl] = useState<string | null>(null);
  const [stopsAt, setStopsAt] = useState<{ here: number; says: string } | null>(null);
  const [startedAt, setStartedAt] = useState<number | null>(null);
  const [over, setOver] = useState<Over | null>(null);
  const act = useRef<{ stillWatching: () => void; finish: (why: Over) => void }>({ stillWatching: () => undefined, finish: () => undefined });

  useEffect(() => {
    let viewId: string | null = null;
    let done = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let heardAt = Date.now();
    // One at a time: Plix wants each report numbered after the last.
    let line: Promise<unknown> = Promise.resolve();
    playback.current = newPlayback();
    setStreamUrl(null);
    setStopsAt(null);
    setStartedAt(null);
    setOver(null);

    const refresh = () => void client.invalidateQueries({ queryKey: [...cameraKeys.all, 'day'] });
    const report = (state?: CameraPlaybackState): CameraPlaybackInput => {
      const now = playback.current;
      now.sequence += 1;
      return { sequence: now.sequence, playedMilliseconds: Math.round(now.played), state: state ?? (document.hidden ? 'hidden' : now.state) };
    };
    const stop = () => {
      clearTimeout(timer);
      done = true;
      if (viewId) void stopLiveView(viewId, report('closed')).then(refresh, () => undefined);
    };
    const finish = (why: Over) => {
      if (done) return;
      stop();
      setOver(why);
    };
    const took = (view: Awaited<ReturnType<typeof startLiveView>>) => {
      heardAt = Date.now();
      setStopsAt({ here: heardAt + view.endsInSeconds * 1_000, says: view.endsAt });
      if (view.streamUrl) setStreamUrl(view.streamUrl);
      timer = setTimeout(() => keep(), view.keepEverySeconds * 1_000);
    };
    const keep = (stillWatching?: true) => {
      clearTimeout(timer);
      line = line.then(async () => {
        if (done || !viewId) return;
        try {
          const view = await keepLiveView(viewId, { playback: report(), ...(stillWatching ? { stillWatching } : {}) });
          clearTimeout(timer);
          if (!done) took(view);
        } catch (error) {
          if (done) return;
          if (endsIt(error)) finish({ code: error.code, message: error.message });
          else if (Date.now() - heardAt > LOST_AFTER_MS) finish({ code: 'LOST', message: 'The connection was lost for too long.' });
          else timer = setTimeout(() => keep(stillWatching), TRY_AGAIN_MS);
        }
      });
    };
    act.current = { stillWatching: () => keep(true), finish };

    startLiveView(cameraId).then(
      (view) => {
        viewId = view.viewId;
        // Closed before it had opened: it is stopped all the same.
        if (done) return stop();
        setStartedAt(Date.now());
        refresh();
        took(view);
      },
      (error: unknown) => {
        if (!done) finish(error instanceof ApiError ? { code: error.code, message: error.message } : { code: 'FAILED', message: 'The live view could not be opened.' });
      },
    );
    window.addEventListener('pagehide', stop);
    return () => {
      window.removeEventListener('pagehide', stop);
      if (!done) stop();
    };
  }, [attempt, cameraId, client, playback]);

  return { streamUrl, stopsAt, startedAt, over, act };
}

interface Playback {
  sequence: number;
  /** Milliseconds of video actually shown. */
  played: number;
  state: CameraPlaybackState;
}
const newPlayback = (): Playback => ({ sequence: 0, played: 0, state: 'loading' });

/** Puts the stream in the video, and keeps count of what was really shown. */
function useStream(video: HTMLVideoElement | null, streamUrl: string | null, playback: RefObject<Playback>, onPicture: () => void) {
  // The address may be signed afresh with every answer. The one playing stays; a broken one is replaced by the newest.
  const latest = useRef(streamUrl);
  useEffect(() => {
    latest.current = streamUrl;
  }, [streamUrl]);
  const has = streamUrl !== null;

  useEffect(() => {
    if (!video || !has) return;
    let gone = false;
    let hls: Hls | null = null;
    let again: ReturnType<typeof setTimeout> | undefined;
    let last = 0;
    const state = (next: CameraPlaybackState) => () => {
      playback.current.state = next;
    };
    const count = () => {
      const step = video.currentTime - last;
      // A jump to catch up with the camera is not time watched.
      if (step > 0 && step < 2) playback.current.played += step * 1_000;
      last = video.currentTime;
    };
    const showing = () => {
      playback.current.state = 'playing';
      onPicture();
    };
    const events: [string, () => void][] = [
      ['timeupdate', count],
      ['playing', showing],
      ['waiting', state('buffering')],
      ['pause', state('paused')],
      ['error', state('error')],
    ];
    for (const [name, run] of events) video.addEventListener(name, run);
    const play = () =>
      void video.play().catch(() => {
        // A browser that will not start with sound starts without it.
        video.muted = true;
        void video.play().catch(state('paused'));
      });

    void import('hls.js').then(({ default: Player }) => {
      if (gone) return;
      if (!Player.isSupported()) {
        // Safari on an iPhone plays the stream itself.
        video.src = latest.current!;
        return play();
      }
      const open = () => {
        hls?.destroy();
        hls = new Player({ lowLatencyMode: true });
        hls.on(Player.Events.MANIFEST_PARSED, play);
        hls.on(Player.Events.ERROR, (_event, problem) => {
          if (!problem.fatal) return;
          playback.current.state = 'error';
          if (problem.type === Player.ErrorTypes.MEDIA_ERROR) return hls?.recoverMediaError();
          clearTimeout(again);
          again = setTimeout(open, 3_000);
        });
        hls.loadSource(latest.current!);
        hls.attachMedia(video);
      };
      open();
    });
    return () => {
      gone = true;
      clearTimeout(again);
      hls?.destroy();
      for (const [name, run] of events) video.removeEventListener(name, run);
      video.removeAttribute('src');
    };
  }, [has, onPicture, playback, video]);
}

const clock = (milliseconds: number) => {
  const seconds = Math.max(0, Math.floor(milliseconds / 1_000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
};

export function LiveView({
  camera,
  shift,
  live,
  commands,
  heardSecondsAgo,
  onClose,
}: {
  camera: ConsoleCamera;
  /** The shift it is on, as the day has it. */
  shift: CameraShift | null;
  live: CameraLiveUse;
  commands: CameraCommands;
  heardSecondsAgo: number | null;
  onClose: () => void;
}) {
  const [attempt, setAttempt] = useState(0);
  const playback = useRef(newPlayback());
  const [video, setVideo] = useState<HTMLVideoElement | null>(null);
  const [frame, setFrame] = useState<HTMLDivElement | null>(null);
  const [picture, setPicture] = useState(false);
  const [muted, setMuted] = useState(false);
  const { streamUrl, stopsAt, startedAt, over, act } = useLiveSession(camera.id, attempt, playback);
  useStream(over ? null : video, streamUrl, playback, useCallback(() => setPicture(true), []));
  const now = useNow(1_000);

  const name = camera.personName ?? camera.name;
  const left = stopsAt ? Math.max(0, Math.ceil((stopsAt.here - now) / 1_000)) : null;
  useEffect(() => {
    if (left === 0) act.current.finish(NOBODY);
  }, [act, left]);
  const noPicture = startedAt !== null && !picture && now - startedAt > PICTURE_WITHIN_MS;
  useEffect(() => {
    if (noPicture) act.current.finish(NO_ANSWER);
  }, [act, noPicture]);

  const again = () => {
    setPicture(false);
    setAttempt((count) => count + 1);
  };
  const usedMinutes = Math.min(live.dailyMinutes, Math.floor(live.usedSeconds / 60));

  return (
    <Dialog onOpenChange={(open) => (open ? undefined : onClose())} open>
      <DialogContent className="block max-w-[calc(100%-2rem)] gap-0 overflow-x-hidden p-0 sm:max-w-[72rem]" showCloseButton={false}>
        <header className="flex flex-wrap items-center gap-x-3.5 border-b py-2 pr-2 pl-4">
          <DialogTitle className="pr-0 text-lg font-bold">{name}</DialogTitle>
          <DialogDescription>{camera.name}</DialogDescription>
          <Button aria-label="Close and stop the live view" className="ml-auto" onClick={onClose} size="icon" variant="ghost">
            <XIcon />
          </Button>
        </header>
        <div className="flex flex-wrap">
          <div className="min-w-0 flex-[999_1_35rem] bg-black" ref={setFrame}>
            <div className="relative aspect-video overflow-hidden">
              {over ? (
                <div className="bg-card text-card-foreground absolute inset-0 flex items-center justify-center overflow-y-auto p-5">
                  <Ended again={again} camera={camera} heard={camera.lastSeenAt} name={name} over={over} />
                </div>
              ) : (
                <>
                  <video aria-label={`${name}’s camera, live`} className="size-full object-contain" muted={muted} onVolumeChange={(event) => setMuted(event.currentTarget.muted)} playsInline ref={setVideo} />
                  {!picture ? (
                    <p className="absolute inset-0 flex items-center justify-center gap-2 text-sm text-white" role="status">
                      <Spinner />
                      {streamUrl ? 'Waiting for the picture…' : 'Asking the camera…'}
                    </p>
                  ) : null}
                  <div className="absolute top-3.5 left-3.5 flex gap-2 text-[13px]">
                    {picture ? (
                      <span className="inline-flex items-center gap-2 rounded-md bg-destructive text-destructive-foreground px-3 py-1 font-bold">
                        <span aria-hidden className="size-2 rounded-full bg-current" />
                        Live
                      </span>
                    ) : null}
                    {startedAt !== null ? (
                      <span className="rounded-md bg-black/70 px-3 py-1 font-semibold text-white tabular-nums">Watching for {clock(now - startedAt)}</span>
                    ) : null}
                  </div>
                  {left !== null && left > 0 && left <= ASK_BEFORE_SECONDS ? (
                    <div aria-label={`Still watching ${name}?`} className="bg-card text-card-foreground absolute inset-x-3.5 bottom-3.5 flex flex-wrap items-center gap-3 rounded-lg border p-4 shadow-lg" role="alertdialog">
                      <div className="min-w-0 flex-[1_1_14rem]">
                        <p className="font-bold">Still watching {name}?</p>
                        <p className="text-muted-foreground text-sm">
                          The live view stops in {left} {left === 1 ? 'second' : 'seconds'}.
                        </p>
                      </div>
                      <Button onClick={() => act.current.stillWatching()} variant="brand">
                        Keep watching
                      </Button>
                      <Button onClick={onClose} variant="outline">
                        Stop
                      </Button>
                    </div>
                  ) : null}
                </>
              )}
            </div>
            {!over ? (
              <div className="flex flex-wrap items-center gap-x-2 px-2 py-1 text-white">
                <PlayerButton label={muted ? 'Turn the sound on' : 'Turn the sound off'} onClick={() => setMuted((value) => !value)}>
                  {muted ? <VolumeXIcon /> : <Volume2Icon />}
                </PlayerButton>
                <span className="flex-1 text-[13px] text-white/75">A few seconds behind the camera</span>
                <PlayerButton label="Full screen" onClick={() => void toggleFullScreen(frame)}>
                  <MaximizeIcon />
                </PlayerButton>
              </div>
            ) : null}
          </div>
          <div className="flex min-w-0 flex-[1_1_18rem] flex-col gap-4 px-5 pt-2 pb-5">
            <dl>
              {shift ? (
                <Fact label="On shift since" note={`${asHours(Math.max(0, (now - Date.parse(shift.startedAt)) / 1_000))} so far`}>
                  {shiftStartWords(shift)}
                </Fact>
              ) : null}
              {camera.recordingSince ? (
                <Fact label="Recording since" note={`${asHours(Math.max(0, (now - Date.parse(camera.recordingSince)) / 1_000))} so far`}>
                  {formatTime(camera.recordingSince)}
                </Fact>
              ) : null}
              <Fact label="Battery">{camera.batteryLevel === null ? 'Not known' : `${camera.batteryLevel}%`}</Fact>
              <Fact label="Last heard">{heardSecondsAgo === null ? 'Not known' : agoWords(heardSecondsAgo)}</Fact>
            </dl>
            <div className="flex flex-col gap-2 text-[13px]">
              <div className="flex justify-between gap-3">
                <span className="text-muted-foreground">Live view today, everyone</span>
                <span className="font-semibold whitespace-nowrap tabular-nums">
                  {usedMinutes} of {live.dailyMinutes} min
                </span>
              </div>
              <div aria-label={`${usedMinutes} of ${live.dailyMinutes} minutes used`} className="bg-muted h-2 overflow-hidden rounded" role="img">
                <div className="bg-brand h-full rounded" style={{ width: `${live.dailyMinutes ? (usedMinutes / live.dailyMinutes) * 100 : 0}%` }} />
              </div>
              {stopsAt && !over ? <span className="text-muted-foreground">This view stops at {formatTime(stopsAt.says)} unless you say you are still watching.</span> : null}
            </div>
            <CommandButtons camera={camera} commands={commands} />
            <div className="flex flex-col gap-2.5">
              <Button className={over ? undefined : 'border-destructive dark:border-destructive text-destructive hover:text-destructive'} onClick={onClose} variant="outline">
                {over ? 'Close' : 'Stop watching'}
              </Button>
              <p className="text-muted-foreground text-xs">Your name, this camera and how long you watched go in the audit log.</p>
            </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function toggleFullScreen(frame: HTMLElement | null) {
  if (document.fullscreenElement) return document.exitFullscreen();
  return frame?.requestFullscreen?.().catch(() => undefined);
}

export function PlayerButton({ label, onClick, children }: { label: string; onClick: () => void; children: ReactNode }) {
  return (
    <button
      aria-label={label}
      className="focus-visible:ring-ring/60 inline-flex size-11 shrink-0 items-center justify-center rounded-lg text-white outline-none hover:bg-white/10 focus-visible:ring-[3px] [&_svg]:size-5"
      onClick={onClick}
      type="button"
    >
      {children}
    </button>
  );
}

function Fact({ label, note, children }: { label: string; note?: string; children: ReactNode }) {
  return (
    <div className="flex justify-between gap-3 border-b py-2.5 text-sm">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="text-right">
        <span className="font-semibold">{children}</span>
        {note ? <span className="text-muted-foreground block text-xs">{note}</span> : null}
      </dd>
    </div>
  );
}

/** Why there is no picture, and what can be done about it. */
function Ended({ over, name, camera, heard, again }: { over: Over; name: string; camera: ConsoleCamera; heard: string | null; again: () => void }) {
  const [title, text, mayTry] =
    over.code === 'LIVE_VIEW_USED_UP'
      ? ['Live view is used up for today', `${over.message} Shift times and recordings still work.`, false]
      : over.code === 'CAMERA_DID_NOT_ANSWER'
        ? [
            `${name}’s camera did not answer`,
            heard ? `It was last heard at ${formatTime(heard)}${camera.batteryLevel === null ? '' : ` with ${camera.batteryLevel}% battery`}. It may be off, or out of signal.` : 'It may be off, or out of signal.',
            true,
          ]
        : [over.code === 'PLIX_LIVE_WAIT' ? 'Live view has to wait' : 'The live view has stopped', over.message, over.code !== 'CAMERA_NOT_ON_SHIFT'];
  return (
    <div className="flex max-w-md items-start gap-3" role="alert">
      <TriangleAlertIcon aria-hidden className="text-warning mt-0.5 size-5 shrink-0" />
      <div className="flex flex-col items-start gap-2">
        <strong>{title}</strong>
        <p className="text-muted-foreground text-sm">{text}</p>
        {mayTry ? (
          <Button onClick={again} size="sm" variant="outline">
            Watch again
          </Button>
        ) : null}
      </div>
    </div>
  );
}
