'use client';

import type { CameraRecording, CameraRecordingPlay } from '@texasrenters/shared';
import { ExternalLinkIcon, MaximizeIcon, PauseIcon, PlayIcon, Volume2Icon, VolumeXIcon } from 'lucide-react';
import { useCallback, useEffect, useImperativeHandle, useRef, useState, type Ref } from 'react';

import { PlayerButton } from '@/components/cameras/live-view';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { playRecording } from '@/lib/cameras';
import { formatTime } from '@/lib/format';
import { cn } from '@/lib/utils';

/**
 * A recording played from Plix, with what was said in it (2026-12-30).
 *
 * The video is a link of Plix's that works for a quarter of an hour. When it
 * stops working mid-way -- paused over lunch -- a new one is asked for, once,
 * and the video goes on from where it was. Every link asked for is an entry in
 * the audit log, so nothing here asks for one nobody pressed play for.
 */

export interface RecordingPlayerHandle {
  toggle: () => void;
}

const clock = (seconds: number) => {
  const whole = Math.max(0, Math.floor(seconds));
  const [hours, minutes] = [Math.floor(whole / 3_600), Math.floor((whole % 3_600) / 60)];
  const rest = String(whole % 60).padStart(2, '0');
  return hours ? `${hours}:${String(minutes).padStart(2, '0')}:${rest}` : `${minutes}:${rest}`;
};

/** A link that breaks sooner than this did not run out: asking for another would only break again. */
const LINK_LASTS_MS = 10 * 60_000;

export function RecordingPlayer({
  recording,
  onPlayingChange,
  ref,
}: {
  recording: CameraRecording;
  onPlayingChange: (playing: boolean) => void;
  ref?: Ref<RecordingPlayerHandle>;
}) {
  const [opened, setOpened] = useState<CameraRecordingPlay | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [playing, setPlaying] = useState(false);
  const [muted, setMuted] = useState(false);
  const known = recording.endedAt ? (Date.parse(recording.endedAt) - Date.parse(recording.startedAt)) / 1_000 : 0;
  const [length, setLength] = useState(known);
  const [at, setAt] = useState(0);
  const video = useRef<HTMLVideoElement>(null);
  const frame = useRef<HTMLDivElement>(null);
  const resume = useRef(0);
  const openedAt = useRef(0);

  const open = useCallback(
    async (stillHere: () => boolean = () => true) => {
      setProblem(null);
      try {
        const next = await playRecording(recording.id);
        if (!stillHere()) return;
        openedAt.current = Date.now();
        setOpened(next);
      } catch (error) {
        if (stillHere()) setProblem(error instanceof Error ? error.message : 'The recording could not be opened.');
      }
    },
    [recording.id],
  );
  useEffect(() => {
    let here = true;
    void open(() => here);
    return () => {
      here = false;
    };
  }, [open]);

  const changed = (next: boolean) => {
    setPlaying(next);
    onPlayingChange(next);
  };
  const toggle = () => {
    const player = video.current;
    if (!player) return;
    if (player.paused) void player.play().catch(() => undefined);
    else player.pause();
  };
  useImperativeHandle(ref, () => ({ toggle }));
  const jump = (seconds: number) => {
    if (!video.current) return;
    video.current.currentTime = seconds;
    setAt(seconds);
    void video.current.play().catch(() => undefined);
  };
  const broke = () => {
    if (Date.now() - openedAt.current > LINK_LASTS_MS) {
      resume.current = at;
      void open();
    } else setProblem('Plix’s video stopped playing.');
  };

  const lines = Array.isArray(opened?.transcript) ? opened.transcript : [];
  const saying = lines.reduce((found, line, index) => (line.at <= at ? index : found), -1);
  const title = recording.title ?? `Recording from ${formatTime(recording.startedAt)}`;

  return (
    <div className="min-w-0">
      <div className="bg-black text-white" ref={frame}>
        <div className="relative aspect-video overflow-hidden">
          {opened ? (
            <video
              aria-label={title}
              autoPlay
              className="size-full object-contain"
              muted={muted}
              onDurationChange={(event) => (Number.isFinite(event.currentTarget.duration) ? setLength(event.currentTarget.duration) : undefined)}
              onError={broke}
              onLoadedMetadata={(event) => {
                if (resume.current) event.currentTarget.currentTime = resume.current;
                resume.current = 0;
              }}
              onPause={() => changed(false)}
              onPlay={() => changed(true)}
              onTimeUpdate={(event) => setAt(event.currentTarget.currentTime)}
              onVolumeChange={(event) => setMuted(event.currentTarget.muted)}
              playsInline
              ref={video}
              src={opened.videoUrl}
            />
          ) : null}
          {problem ? (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-black/85 p-5 text-center text-sm" role="alert">
              {problem}
              <Button
                onClick={() => {
                  resume.current = at;
                  void open();
                }}
                size="sm"
                variant="secondary"
              >
                Try again
              </Button>
            </div>
          ) : !opened ? (
            <p className="absolute inset-0 flex items-center justify-center gap-2 text-sm" role="status">
              <Spinner />
              Opening the recording…
            </p>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-x-2.5 px-2 py-1">
          <PlayerButton label={playing ? 'Pause' : 'Play'} onClick={toggle}>
            {playing ? <PauseIcon /> : <PlayIcon />}
          </PlayerButton>
          <span className="font-mono text-[13px] tabular-nums">{clock(at)}</span>
          <input
            aria-label="Where in the recording"
            aria-valuetext={`${clock(at)} of ${clock(length)}`}
            className="h-6 min-w-24 flex-1 cursor-pointer accent-brand"
            disabled={!opened}
            max={Math.max(1, Math.floor(length))}
            min={0}
            onChange={(event) => {
              const next = Number(event.target.value);
              setAt(next);
              if (video.current) video.current.currentTime = next;
            }}
            step={1}
            type="range"
            value={Math.min(at, Math.max(1, length))}
          />
          <span className="font-mono text-[13px] tabular-nums">{clock(length)}</span>
          <PlayerButton label={muted ? 'Turn the sound on' : 'Turn the sound off'} onClick={() => setMuted((value) => !value)}>
            {muted ? <VolumeXIcon /> : <Volume2Icon />}
          </PlayerButton>
          <PlayerButton
            label="Full screen"
            onClick={() => void (document.fullscreenElement ? document.exitFullscreen() : frame.current?.requestFullscreen?.().catch(() => undefined))}
          >
            <MaximizeIcon />
          </PlayerButton>
        </div>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 pt-2.5">
        <h3 className="text-heading text-sm font-bold">What was said</h3>
        {recording.plixUrl ? (
          <Button asChild size="sm" variant="ghost">
            <a href={recording.plixUrl} rel="noreferrer" target="_blank">
              Open in Plix
              <ExternalLinkIcon />
            </a>
          </Button>
        ) : null}
      </div>
      {lines.length ? (
        <ul className="max-h-72 overflow-y-auto px-1.5 pb-3.5">
          {lines.map((line, index) => (
            <li className={cn('flex gap-3 rounded-md px-2.5 py-1.5', index === saying && 'bg-accent')} key={`${line.at}:${index}`}>
              <button aria-label={`Go to ${clock(line.at)}`} className="text-success shrink-0 font-mono text-[13px] font-semibold underline-offset-2 hover:underline" onClick={() => jump(line.at)} type="button">
                {clock(line.at)}
              </button>
              <span className="text-sm">{line.text}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-muted-foreground px-4 pt-1 pb-4 text-sm">
          {!opened ? 'Opening…' : opened.transcript === 'FAILED' ? 'Plix has the words, and they could not be read just now.' : 'Plix has not written down what was said in this one.'}
        </p>
      )}
    </div>
  );
}
