'use client';

import type {
  AssignedStop,
  JobberOnlyStop,
  TechnicianAssignments,
  TechnicianPhone,
  TechnicianPosition,
  TechnicianRoute,
} from '@texasrenters/shared';
import { Fragment } from 'react';

import { StatusChip, StatusDot } from '@/components/technician-status-chip';
import { listDay } from '@/lib/route-plan';
import type { Motion } from '@/lib/technician-motion';
import {
  dayProgress,
  rowStatus,
  startedVisit,
  statusChip,
  statusDetail,
  statusReasons,
} from '@/lib/technician-status';
import { cn } from '@/lib/utils';

/**
 * Who is out, where they were last, and how much work is theirs.
 *
 * Beside the map rather than on it. The map answers "where is everybody"; this
 * answers "who is everybody, and what are they doing" — and the two questions
 * want different shapes. A dispatcher scanning a list reads names and counts
 * far faster than they read a scatter of pins.
 *
 * Selecting a person is the join between the two: the map shows only what is
 * theirs, which is the only way to see one round when five hundred and
 * sixty-six properties are drawn.
 */

export interface RosterEntry {
  technicianId: string;
  displayName: string;
  stops: AssignedStop[];
  /**
   * What Jobber has them on that is not one of `stops` (2026-12-03): work
   * orders, sign placements, a visit whose inspection is elsewhere here.
   * Listed and pinned, never routed.
   */
  jobberOnly?: JobberOnlyStop[];
  position: TechnicianPosition | null;
  /**
   * Their phone, with or without a position (2026-12-08): whether the app is
   * open, when it last was, and what it says about recording. Undefined until
   * the phones have loaded, and for somebody the server lists no phone for.
   */
  phone?: TechnicianPhone | null;
}

/**
 * Everyone worth showing, from the two sources the page already holds.
 *
 * Union rather than intersection, deliberately. Somebody with work and no
 * position has not started or has no signal; somebody with a position and no
 * work is out with nothing booked. Both are things a dispatcher needs to see,
 * and an inner join would hide exactly the two cases worth asking about.
 */
/**
 * Whether a technician belongs on the map for the day being looked at.
 *
 * Scheduled work decides it -- not whether their phone is reporting.
 *
 * Offline **with** stops stays. The forecast and the drawn route depend on
 * seeing that technician, and somebody who has not started yet is exactly who a
 * dispatcher is looking for at eight in the morning.
 *
 * Nothing scheduled leaves, online or not. Showing those rows was actively
 * harmful: the map fits itself to every marker, so an office tester with no
 * work and a last position in the Philippines dragged the whole view across the
 * Pacific and away from every Texas stop.
 */
export function isOnTheDay(entry: RosterEntry): boolean {
  // Jobber work counts: somebody Jobber sent out on work orders alone is out.
  return entry.stops.length > 0 || Boolean(entry.jobberOnly?.length);
}

/** Their stops and their Jobber-only visits, the day's whole count. */
const dayCount = (entry: RosterEntry) => entry.stops.length + (entry.jobberOnly?.length ?? 0);

export function buildRoster(
  positions: readonly TechnicianPosition[],
  assignments: readonly TechnicianAssignments[],
  phones: readonly TechnicianPhone[] = [],
): RosterEntry[] {
  const entries = new Map<string, RosterEntry>();

  for (const assignment of assignments)
    entries.set(assignment.technicianId, {
      technicianId: assignment.technicianId,
      displayName: assignment.displayName,
      stops: assignment.stops,
      jobberOnly: assignment.jobberOnly,
      position: null,
    });

  for (const position of positions) {
    const existing = entries.get(position.technicianId);
    if (existing) existing.position = position;
    else
      entries.set(position.technicianId, {
        technicianId: position.technicianId,
        displayName: position.technician?.displayName ?? 'Unknown technician',
        stops: [],
        position,
      });
  }

  // Each person's phone, onto the row they already have. A phone never adds a
  // row: who is on the page is decided by work and by positions, as before.
  for (const phone of phones) {
    const existing = entries.get(phone.technicianId);
    if (existing) existing.phone = phone;
  }

  // Working people first, then by name. Somebody with stops is the reason this
  // panel exists; somebody idle is context.
  return [...entries.values()].sort(
    (left, right) =>
      dayCount(right) - dayCount(left) ||
      left.displayName.localeCompare(right.displayName),
  );
}

/**
 * The line beside the chip, printed whole and broken only after a dot.
 *
 * From #747 (2026-12-09): one line cut to fit read "Phone last seen Fri 5:0…"
 * on production, the time it exists to give cut off. Each part between the
 * dots is its own box, so a narrow row breaks after a dot and never inside a
 * time; the dot stays with the part before it, so no line starts with one.
 */
function LineParts({ line }: { line: string }) {
  const parts = line.split(' · ');
  return parts.map((part, index) => (
    // The parts of one line, in the order it gives them: nothing reorders.
    <Fragment key={`${index}:${part}`}>
      {index ? ' ' : null}
      <span className="inline-block">{index < parts.length - 1 ? `${part}\u00a0·` : part}</span>
    </Fragment>
  ));
}

/** Stable empties, so a roster handed nothing does not rebuild its rows every render. */
const NO_MOTIONS: ReadonlyMap<string, Motion | null> = new Map();
const NO_ROUTES: ReadonlyMap<string, TechnicianRoute> = new Map();

/**
 * Everybody out on the day, a row each (2026-12-09).
 *
 * A row was a dot, a name, one line cut off mid-word ("Phone last seen Fri
 * 5:0...") and a count, in a 280 pixel column; and it said "online" for an
 * open app with no location, over a map with nobody on it. A row now says, in
 * the one status every part of the map reads (`rowStatus`): how the phone is
 * doing, in a chip; how fast and which way, or when it was last heard from;
 * why, in a whole sentence; and how much of the day is done, counted as
 * Jobber's calendar counts it.
 *
 * Picking a row opens that technician's day in place of this list -- see
 * `TechnicianDayPanel` -- so a row never grows a list under it.
 */
export function TechnicianRoster({
  colors = null,
  dayPhrase = 'today',
  entries,
  motions = NO_MOTIONS,
  now = Date.now(),
  onSelect,
  routes = NO_ROUTES,
}: {
  /** Each person's colour on the map, beside their name, so a line on the map leads back to a row here. */
  colors?: ReadonlyMap<string, string> | null;
  /**
   * The day being looked at, as a sentence says it: "today", or "on Oct 5,
   * 2026". The empty roster said "today" whatever day was picked
   * (console-development).
   */
  dayPhrase?: string;
  entries: RosterEntry[];
  /** How each person is moving, from the last few minutes of positions the page has seen. */
  motions?: ReadonlyMap<string, Motion | null>;
  /** The page's clock: every row, pin and count reads the same instant. */
  now?: number;
  onSelect: (technicianId: string) => void;
  /**
   * Each person's planned drive, where the page already holds it for the
   * map's dashed lines: which stop is next. Never asked for here -- a route is
   * a billed request, and a list of names is no reason to make one.
   */
  routes?: ReadonlyMap<string, TechnicianRoute>;
}) {
  if (!entries.length)
    return (
      <p className="text-muted-foreground p-4 text-sm">
        Nobody has work scheduled {dayPhrase} and no handset has reported a position.
      </p>
    );

  return (
    <ul className="divide-border divide-y">
      {entries.map((entry) => {
        const motion = motions.get(entry.technicianId) ?? null;
        const status = rowStatus(entry, motion, now);
        const { done, total } = dayProgress(entry);
        const detail = statusDetail(entry, status, motion, now);
        const next = listDay(entry.stops, routes.get(entry.technicianId), null).find(
          (listing) => listing.role === 'NEXT',
        );
        const reasons = statusReasons(entry, status, now, {
          nextStopName: next?.stop.propertyName,
          // Where they pressed Start is the only "here" a list can know: the
          // trail that says so for certain is read for one person at a time.
          currentStopName: startedVisit(entry.stops)?.propertyName,
        });
        const color = colors?.get(entry.technicianId);
        return (
          <li key={entry.technicianId}>
            <button
              className="hover:bg-muted/60 focus-visible:ring-ring flex w-full items-start gap-2.5 px-3 py-3 text-left outline-none focus-visible:ring-2"
              data-status={status}
              onClick={() => onSelect(entry.technicianId)}
              type="button"
            >
              <StatusDot className="mt-1.5" status={status} />
              <span className="min-w-0 flex-1 space-y-1">
                <span className="flex min-w-0 items-baseline gap-2">
                  <span className="flex min-w-0 flex-1 items-center gap-1.5">
                    <span className="text-sm font-semibold break-words">{entry.displayName}</span>
                    {color ? (
                      <span
                        aria-hidden
                        className="h-1 w-3.5 shrink-0 rounded-full"
                        style={{ backgroundColor: color }}
                        title="Their colour on the map"
                      />
                    ) : null}
                  </span>
                  <span className="text-muted-foreground shrink-0 text-xs tabular-nums">
                    {total === 0 ? '–' : `${done} of ${total} done`}
                  </span>
                </span>
                <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <StatusChip label={statusChip(status, entry.position, now)} status={status} />
                  {detail ? (
                    <span className="text-muted-foreground text-xs tabular-nums" data-detail title={detail}>
                      <LineParts line={detail} />
                    </span>
                  ) : null}
                </span>
                {/* Whole sentences, wrapped: the one line this used to be was
                    cut off before it said anything. */}
                {reasons.map((reason) => (
                  <span className="text-muted-foreground block text-xs leading-snug" key={reason}>
                    {reason}
                  </span>
                ))}
                {total ? (
                  <span
                    aria-hidden
                    className="bg-muted mt-1.5 block h-1 overflow-hidden rounded-full"
                  >
                    <span
                      className={cn(
                        'block h-full',
                        status === 'OFFLINE' || status === 'NEVER_SIGNED_IN'
                          ? 'bg-map-technician-stale'
                          : 'bg-map-technician',
                      )}
                      style={{ width: `${Math.round((done / total) * 100)}%` }}
                    />
                  </span>
                ) : null}
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
