'use client';

import type { TechnicianPhone, TechnicianPosition } from '@texasrenters/shared';
import { InfoIcon, LocateFixedIcon, LocateIcon, TriangleAlertIcon } from 'lucide-react';

import { MAP_OVERLAY_ATTRIBUTE } from '@/components/map-camera';
import { Button } from '@/components/ui/button';
import { businessTimeOfDay } from '@/lib/clock';
import { formatCompass, formatDuration } from '@/lib/format';
import { motionOf, speedKmh, type MotionSample } from '@/lib/technician-motion';
import {
  ageText,
  firstName,
  hasFreshPosition,
  statusDetail,
  statusReasons,
  type RowStatus,
} from '@/lib/technician-status';
import { trackingProblem, trackingSummary } from '@/lib/tracking-status';
import { useNow } from '@/lib/use-now';
import { cn } from '@/lib/utils';

/**
 * The picked technician, along the bottom of the map.
 *
 * The way a navigation app shows a drive: how fast, which way, and whether any
 * of it is current. It sits inside the map as a control, not over it, so it
 * stays on screen in fullscreen and clear of the map's own logo and buttons.
 *
 * **It is there for everybody now, not only for somebody with a position**
 * (2026-12-09). It used to be drawn only when the picked technician had sent
 * one, so picking the one person "online" -- an open app on a phone that
 * allows no location -- showed nothing under the map at all, and the office
 * took the speed and the heading for removed. Somebody with no position to
 * read gets the same panel saying so, and why.
 */

const overlay = { [MAP_OVERLAY_ATTRIBUTE]: '' };

/** Who the panel is about: a row of the roster, or anything shaped like one. */
export interface HudSubject {
  displayName: string;
  position: TechnicianPosition | null;
  phone?: TechnicianPhone | null;
}

/** The first stop still ahead of them, with the drive to it and when they get there. */
export interface HudNextStop {
  name: string;
  driveSeconds: number | null;
  /** ISO 8601, from the day's projection. Absent where nothing projects one. */
  arriveAt?: string | null;
}

/** A small compass needle, turned to the heading. */
function HeadingNeedle({ heading }: { heading: number | null }) {
  return (
    <svg aria-hidden className="size-9 shrink-0" viewBox="0 0 36 36">
      <circle className="fill-muted stroke-border" cx="18" cy="18" r="16.5" strokeWidth="1" />
      {heading === null ? (
        <circle className="fill-muted-foreground" cx="18" cy="18" r="2.5" />
      ) : (
        <path
          className="fill-map-technician"
          d="M18 6 L24 27 L18 23 L12 27 Z"
          style={{
            transform: `rotate(${heading}deg)`,
            transformOrigin: '18px 18px',
            transition: 'transform 700ms ease-out',
          }}
        />
      )}
    </svg>
  );
}

function Cell({ children, className }: { children: React.ReactNode; className?: string }) {
  return <div className={cn('flex min-w-0 items-center gap-2.5 px-3.5 py-2', className)}>{children}</div>;
}

/** Where they are headed: dropped first when the map is narrow, because it is also in the list beside it. */
function NextStopCell({ nextStop }: { nextStop: HudNextStop }) {
  const arrives = businessTimeOfDay(nextStop.arriveAt);
  return (
    <Cell className="hidden max-w-[16rem] md:flex">
      <div className="flex min-w-0 flex-col leading-tight">
        <span className="text-muted-foreground text-[11px] font-medium tracking-wide uppercase">
          Next stop
        </span>
        <span className="truncate text-sm font-medium">{nextStop.name}</span>
        {nextStop.driveSeconds === null ? null : (
          <span className="text-muted-foreground font-mono text-xs tabular-nums">
            {formatDuration(nextStop.driveSeconds)} drive{arrives ? ` · arrives ${arrives}` : ''}
          </span>
        )}
      </div>
    </Cell>
  );
}

export function TechnicianHud({
  current = null,
  nextStop,
  placed = null,
  status,
  subject,
  track,
}: {
  /** The visit under way, by their trail or by the Start they pressed, and how long they have been there. */
  current?: { name: string | null; onSiteSeconds: number } | null;
  nextStop: HudNextStop | null;
  /**
   * Where the visit they started puts them, or the last one they finished
   * when that is newer, for somebody with no position to read.
   */
  placed?: { propertyName: string; kind: 'STARTED' | 'FINISHED'; at: string } | null;
  /** What their phone is doing, by the rule the rest of the page reads. */
  status: RowStatus;
  subject: HudSubject;
  track: readonly MotionSample[];
}) {
  const now = useNow(1_000);
  const { position } = subject;
  const name = subject.displayName;
  const first = firstName(name);
  const tracking = subject.phone?.tracking ?? position?.tracking ?? null;
  // Why the marker may not be telling the whole story, in the phone's own
  // words -- the reason a stalled marker used to arrive without.
  const problem = trackingProblem(tracking);
  const phone = trackingSummary(tracking);

  // An account nobody has signed in to: there is no phone to say anything about.
  if (status === 'NEVER_SIGNED_IN') return null;

  if (!hasFreshPosition(status) || !position) {
    const reasons = statusReasons({ ...subject, stops: [] }, status, now);
    const detail = statusDetail(subject, status, null, now);
    const title =
      status === 'APP_OPEN' ? `No location from ${first}’s phone` : detail ? `Offline · ${detail}` : 'Offline';
    const why =
      status === 'APP_OPEN'
        ? `Speed and heading need it. ${reasons[0] ?? ''}`
        : `The map shows ${first}’s planned day, not the old position.`;
    return (
      <div
        {...overlay}
        aria-label={`${name}: ${title}. ${why}`}
        className="bg-popover text-popover-foreground mx-2.5 mb-2 flex max-w-[calc(100vw-2rem)] items-stretch divide-x overflow-hidden rounded-xl border shadow-lg"
        data-hud={status}
        role="group"
        title={phone ?? undefined}
      >
        <Cell className="max-w-[22rem] items-start">
          {status === 'APP_OPEN' && problem?.tone !== 'advice' ? (
            <TriangleAlertIcon aria-hidden className="text-warning mt-0.5 size-4 shrink-0" />
          ) : (
            <InfoIcon aria-hidden className="text-muted-foreground mt-0.5 size-4 shrink-0" />
          )}
          <div className="flex min-w-0 flex-col leading-tight">
            <span className="text-sm font-semibold">{title}</span>
            <span className="text-muted-foreground mt-0.5 text-xs leading-snug">{why}</span>
          </div>
        </Cell>
        <Cell className="min-w-[9rem]">
          <div className="flex min-w-0 flex-col leading-tight">
            <span className="flex items-center gap-1.5 text-sm font-semibold">
              <span
                aria-hidden
                className={cn(
                  'inline-block size-2 shrink-0 rounded-full',
                  status === 'APP_OPEN' ? 'bg-warning' : 'bg-map-technician-stale',
                )}
              />
              {status === 'APP_OPEN' ? 'App open now' : 'Offline'}
            </span>
            <span className="text-muted-foreground text-xs">
              {name}
              {placed
                ? placed.kind === 'FINISHED'
                  ? ` · last known at ${placed.propertyName}`
                  : ` · at ${placed.propertyName}`
                : ''}
            </span>
            {placed ? (
              <span className="text-muted-foreground text-[11px]">
                {placed.kind === 'FINISHED'
                  ? `finished there at ${businessTimeOfDay(placed.at)}, no position since`
                  : `since ${businessTimeOfDay(placed.at)}, by Start in the app`}
              </span>
            ) : null}
          </div>
        </Cell>
        {nextStop ? <NextStopCell nextStop={nextStop} /> : null}
      </div>
    );
  }

  const motion = motionOf(track, now);
  const behind = status === 'LIVE_BEHIND';
  // Nothing old is presented as current: a speed from a fix minutes ago is a
  // claim about the past dressed as the present.
  const fresh = !behind && Boolean(motion?.live);
  const still = status === 'LIVE_STILL';
  // Standing still is a speed of nought, not an unknown one: a still phone
  // sends nothing, and says it is recording.
  const kmh = fresh ? speedKmh(motion?.speedMetersPerSecond ?? null) : still ? 0 : null;
  const heading = fresh ? (motion?.headingDegrees ?? null) : null;
  const age = Math.max(0, now - Date.parse(position.recordedAt));
  const label = behind
    ? `Last position ${ageText(age)}`
    : status === 'LIVE_DRIVING'
      ? motion?.state === 'STOPPED'
        ? 'Stopped'
        : 'Driving'
      : current?.name
        ? `At ${current.name}`
        : motion?.live && motion.state === 'ON_FOOT'
          ? 'On foot'
          : 'Not moving';
  /** What the dials cannot say for themselves, under them. */
  const notes: { tone: 'warning' | 'advice'; message: string }[] = [
    ...(behind
      ? [{ tone: 'advice' as const, message: 'Speed and heading come back with the next position.' }]
      : []),
    ...(still && current
      ? [
          {
            tone: 'advice' as const,
            message: `There for ${formatDuration(current.onSiteSeconds)}. No heading while still.`,
          },
        ]
      : []),
    ...(problem ? [problem] : []),
  ];

  return (
    <div
      {...overlay}
      aria-label={`${name}: ${label}${problem ? `. ${problem.message}` : ''}`}
      className="bg-popover text-popover-foreground mx-2.5 mb-2 flex max-w-[calc(100vw-2rem)] flex-col overflow-hidden rounded-xl border shadow-lg"
      data-hud={status}
      role="group"
      title={phone ?? undefined}
    >
      <div className="flex items-stretch divide-x">
        <Cell className="pr-4">
          <div
            className={cn(
              'flex size-14 shrink-0 flex-col items-center justify-center rounded-full border-[3px]',
              status === 'LIVE_DRIVING' && motion?.state === 'DRIVING' ? 'border-map-technician' : 'border-border',
              // Dashed: the dial is waiting for a position, not reading zero.
              behind && 'border-dashed',
            )}
          >
            <span className="font-mono text-xl leading-none font-semibold tabular-nums">{kmh ?? '–'}</span>
            <span className="text-muted-foreground mt-0.5 text-[10px] leading-none font-medium">km/h</span>
          </div>
          {/* Said, rather than implied by a smaller number: a speed read off
              two positions is an estimate, and a dispatcher deciding whether
              somebody was speeding deserves to know which kind they are
              looking at. */}
          {fresh && motion?.source === 'TRAIL' && kmh ? (
            <span className="text-muted-foreground text-[11px] leading-tight">
              estimated
              <br />
              from trail
            </span>
          ) : null}
        </Cell>

        <Cell>
          <HeadingNeedle heading={heading} />
          <div className="flex flex-col leading-tight">
            <span className="text-sm font-semibold">{heading === null ? '–' : formatCompass(heading)}</span>
            <span className="text-muted-foreground font-mono text-xs tabular-nums">
              {heading === null ? 'Heading' : `${Math.round(heading)}°`}
            </span>
          </div>
        </Cell>

        <Cell className="min-w-[9rem]">
          <div className="flex min-w-0 flex-col leading-tight">
            <span className="flex items-center gap-1.5 text-sm font-semibold">
              <span
                aria-hidden
                className={cn(
                  'inline-block size-2 shrink-0 rounded-full',
                  behind ? 'border-map-technician border-2' : 'bg-map-technician',
                )}
              />
              <span className="truncate">{label}</span>
            </span>
            <span className="text-muted-foreground truncate text-xs">
              {name}
              {behind ? null : !fresh && still ? (
                <> · no movement since {businessTimeOfDay(position.recordedAt)}</>
              ) : (
                <> · {ageText(age)}</>
              )}
            </span>
          </div>
        </Cell>

        {nextStop ? <NextStopCell nextStop={nextStop} /> : null}
      </div>

      {notes.map((note) => (
        <div className="flex items-start gap-2 border-t px-3.5 py-2 text-xs leading-snug" key={note.message}>
          {note.tone === 'warning' ? (
            <TriangleAlertIcon aria-hidden className="text-warning mt-px size-3.5 shrink-0" />
          ) : (
            <InfoIcon aria-hidden className="text-muted-foreground mt-px size-3.5 shrink-0" />
          )}
          <span>{note.message}</span>
        </div>
      ))}
    </div>
  );
}

/**
 * Hand the camera back to the map.
 *
 * Always shown, and labelled: a bare target icon in a corner of a map full of
 * small icons is a control nobody finds, which this console has shipped once
 * already. It says "Following" while the map is following somebody, so the
 * reader can tell the map is moving on its own rather than drifting, and turns
 * primary once they have moved the map themselves -- the moment it is needed.
 */
export function RecenterControl({
  following,
  onRecenter,
  readerMoved,
  subject,
}: {
  /** A technician is focused, so centring on them means following them. */
  following: boolean;
  onRecenter: () => void;
  readerMoved: boolean;
  /** Who or what it centres on, for the accessible name. */
  subject: string;
}) {
  const isFollowing = following && !readerMoved;
  return (
    <div {...overlay} className="m-2.5">
      <Button
        aria-label={isFollowing ? `Following ${subject}. Re-center` : `Re-center on ${subject}`}
        className="shadow-md"
        onClick={onRecenter}
        size="sm"
        variant={readerMoved ? 'default' : 'secondary'}
      >
        {isFollowing ? <LocateFixedIcon className="text-map-technician" /> : <LocateIcon />}
        {isFollowing ? 'Following' : 'Re-center'}
      </Button>
    </div>
  );
}
