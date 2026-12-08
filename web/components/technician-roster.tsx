'use client';

import type {
  AssignedStop,
  JobberOnlyStop,
  TechnicianAssignments,
  TechnicianDayTimeline,
  TechnicianPhone,
  TechnicianPosition,
  TechnicianRoute,
} from '@texasrenters/shared';
import { isFinishedStatus, isLocationPaused, presenceOfTechnician } from '@texasrenters/shared';
import { CheckIcon, LocateFixedIcon, MapPinIcon, PlusIcon } from 'lucide-react';
import { Fragment } from 'react';

import { SECTION_LABEL } from '@/components/panel';
import { RemoveStopButton } from '@/components/remove-stop-button';
import { STATUS_MAP } from '@/components/status-badge';
import { Button } from '@/components/ui/button';
import { INSPECTION_TYPE_CHILDREN } from '@/lib/admin-navigation';
import { businessTimeOfDay } from '@/lib/clock';
import { formatDistance, formatDuration, formatRelative, humanize } from '@/lib/format';
import { NEVER_SIGNED_IN, phoneGivesReason, phoneLine } from '@/lib/tracking-status';
import { cn } from '@/lib/utils';
import {
  arrivalTime,
  describeOrigin,
  actualDayTotals,
  actualVisits,
  historyTotals,
  isPlanned,
  listDay,
  offRoadNetwork,
  onSiteSeconds,
  routeNotDrawn,
  timingNote,
  visitTimes,
  withoutLocation,
} from '@/lib/route-plan';

/**
 * Who is out, where they were last, and how much work is theirs.
 *
 * Beside the map rather than on it. The map answers "where is everybody"; this
 * answers "who is everybody, and what are they doing" — and the two questions
 * want different shapes. A dispatcher scanning a list reads names and counts
 * far faster than they read a scatter of pins.
 *
 * Selecting a person is the join between the two: the map dims everything that
 * is not theirs, which is the only way to see one round when five hundred and
 * forty-six properties are drawn.
 */

/** Past this, a position is history rather than an answer to "where are they". */
const STALE_AFTER_MS = 30 * 60_000;

/**
 * A stop's type and status in the words the rest of the console uses
 * (console-development): "Move-in" as the navigation says it, "Submitted" as
 * the status badges say it -- not "Move in" and "Technician submitted".
 */
const typeTitle = (type: string) =>
  INSPECTION_TYPE_CHILDREN.find((child) => child.type === type)?.title ?? humanize(type);
const statusLabel = (status: string) => STATUS_MAP[status]?.label ?? humanize(status);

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

/** Whether they are out there now, by their position or by their app being open. */
export const rosterPresence = (entry: Pick<RosterEntry, 'position' | 'phone'>, now = Date.now()) =>
  presenceOfTechnician(entry.position, entry.phone, now);

/**
 * The line under a name: where they were last heard from, and why not since.
 *
 * Unchanged for anybody reporting. For somebody who is not, it says what their
 * phone last said -- see `phoneLine` -- before the age of the position, which
 * on its own ("4 days ago") never said whether to worry.
 */
export function rosterLine(entry: Pick<RosterEntry, 'position' | 'phone'>, now = Date.now()): string {
  const { position } = entry;
  if (position && isLocationPaused(position, now))
    return `App open · location paused since ${
      businessTimeOfDay(position.recordedAt) ?? formatRelative(position.recordedAt)
    }`;
  const said = rosterPresence(entry, now) === 'ONLINE' && position ? null : phoneLine(entry.phone, now);
  // Somebody with a position has signed in, whatever the record of it says.
  const phone = position && said === NEVER_SIGNED_IN ? null : said;
  if (!position) {
    if (!phone) return 'No position reported';
    // Open now, never signed in, or the phone's own reason: the line already
    // says why there is no position. Otherwise it would read as a phone in
    // working order, which one that has never given a position is not.
    const explained =
      entry.phone?.app.connected || phone === NEVER_SIGNED_IN || phoneGivesReason(entry.phone);
    return explained ? phone : `${phone} · no position reported`;
  }
  const heard = formatRelative(position.recordedAt);
  return phone ? `${phone} · position ${heard}` : heard;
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
 * Jobber's visits for the person that are not stops of theirs here
 * (2026-12-03: Jobber had six on a technician's day, the map two). Below the
 * stops and never numbered, because they are not in the drawn route; one with
 * a building highlights it on the map as a stop does.
 */
function JobberOnlyList({
  visits,
  onSelectStop,
  selectedStopBuildingId,
}: {
  visits: readonly JobberOnlyStop[];
  onSelectStop?: (buildingId: string | null) => void;
  selectedStopBuildingId?: string | null;
}) {
  return (
    <div className="border-border mt-2 border-t pt-2">
      <p className={SECTION_LABEL}>Also in Jobber</p>
      <ul className="mt-1 space-y-0.5">
        {visits.map((visit) => {
          const mappable = Boolean(visit.buildingId && onSelectStop);
          const focused = Boolean(visit.buildingId && visit.buildingId === selectedStopBuildingId);
          const Row = mappable ? 'button' : 'span';
          return (
            <li
              className={`flex gap-2 py-1 text-xs leading-snug ${visit.completed ? 'opacity-60' : ''}`}
              key={visit.jobberVisitId}
            >
              {visit.completed ? (
                <CheckIcon aria-label="Done in Jobber" className="text-muted-foreground mt-0.5 size-3 shrink-0" />
              ) : null}
              <Row
                {...(mappable
                  ? {
                      'aria-pressed': focused,
                      onClick: () => onSelectStop?.(focused ? null : visit.buildingId),
                      type: 'button' as const,
                    }
                  : {})}
                className={`min-w-0 flex-1 text-left ${
                  mappable
                    ? 'hover:text-foreground focus-visible:ring-ring cursor-pointer rounded-sm outline-none focus-visible:ring-2'
                    : ''
                }`}
              >
                <span className={`block truncate font-medium ${focused ? 'underline underline-offset-2' : ''}`}>
                  {visit.propertyName}
                </span>
                {visit.title ? (
                  <span className="text-muted-foreground block truncate">
                    {visit.title}
                    {visit.jobNumber ? ` · #${visit.jobNumber}` : ''}
                  </span>
                ) : null}
                <span className="text-muted-foreground block">
                  {visit.completed ? 'Done in Jobber · ' : ''}
                  {visit.why}
                  {visit.buildingId ? '' : ' · not on the map'}
                </span>
              </Row>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function Dot({
  position,
  phone,
}: {
  position: TechnicianPosition | null;
  phone?: TechnicianPhone | null;
}) {
  // Open in the app counts as live, whatever the location is doing -- and
  // whether or not the phone has ever given one.
  if (position?.app?.connected || phone?.app.connected)
    return <span aria-hidden="true" className="bg-map-technician block size-2.5 shrink-0 rounded-full" />;

  if (!position)
    return (
      <span
        aria-hidden="true"
        className="border-muted-foreground/50 block size-2.5 shrink-0 rounded-full border"
      />
    );

  const stale = Date.now() - Date.parse(position.recordedAt) > STALE_AFTER_MS;
  return (
    <span
      aria-hidden="true"
      className={`block size-2.5 shrink-0 rounded-full ${
        stale ? 'bg-map-technician-stale' : 'bg-map-technician'
      }`}
    />
  );
}

/**
 * The line under a name, printed whole.
 *
 * It was one line cut to what fitted beside the count, and beside "3/9 done"
 * that was 145 px of a 280 px column: "Phone last seen Fri 5:03 PM · position
 * 4 days ago" read "Phone last seen Fri 5:0…" on production (2026-12-08), the
 * time it exists to give cut off and the rest only in a tooltip.
 *
 * So it wraps, and each part between the dots is its own box: the line breaks
 * after a dot, not in the middle of a time. A part longer than the row breaks
 * at its own spaces, as any sentence would. The dot stays with the part before
 * it, so no line starts with one.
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

/** "Alex" from "Alex Example": how the office says it, and short enough for a button. */
const firstName = (displayName: string) => displayName.trim().split(/\s+/)[0] || displayName;

/**
 * What can be done with the selected technician's day, above it rather than
 * under the last stop: eight stops down is where "Add visit" used to be, and
 * where nobody looked for it.
 */
function DayActions({
  entry,
  onAddVisit,
  onFocusTechnician,
}: {
  entry: RosterEntry;
  onAddVisit?: (entry: RosterEntry) => void;
  onFocusTechnician?: (technicianId: string) => void;
}) {
  if (!onAddVisit && !onFocusTechnician) return null;
  const name = firstName(entry.displayName);
  // The standard small button, not a hand-shrunk one (console-development).
  return (
    <div className="mb-2 flex flex-wrap gap-1.5">
      {onFocusTechnician ? (
        <Button
          disabled={!entry.position}
          onClick={() => onFocusTechnician(entry.technicianId)}
          size="sm"
          title={entry.position ? undefined : 'No position reported yet'}
          type="button"
          variant="outline"
        >
          <LocateFixedIcon aria-hidden />
          See {name}&rsquo;s location
        </Button>
      ) : null}
      {onAddVisit ? (
        <Button
          onClick={() => onAddVisit(entry)}
          size="sm"
          type="button"
          variant="outline"
        >
          <PlusIcon aria-hidden />
          Add visit
        </Button>
      ) : null}
    </div>
  );
}

export function TechnicianRoster({
  colors = null,
  dayPhrase = 'today',
  entries,
  onAddVisit,
  onFocusTechnician,
  onRemoveStop,
  onSelect,
  onSelectStop,
  route,
  selectedId,
  selectedStopBuildingId = null,
  timeline = null,
}: {
  /**
   * Open the page's "Add visit" panel for the selected technician (the office,
   * 2026-10-02). Absent for a reader who may neither assign nor create
   * inspections, and then there is no button.
   */
  onAddVisit?: (entry: RosterEntry) => void;
  /**
   * Take the map back to the selected technician and follow them again, from
   * wherever it has gone -- a stop picked from the list, a property clicked on
   * the map (the office, 2026-10-02: "add a button saying see Moses
   * location"). Their name toggles the list; this never does.
   */
  onFocusTechnician?: (technicianId: string) => void;
  /** Each person's colour on the map, beside their name, so a line on the map leads back to a row here. */
  colors?: ReadonlyMap<string, string> | null;
  /**
   * The day being looked at, as a sentence says it: "today", or "on Oct 5,
   * 2026". The empty roster said "today" whatever day was picked
   * (console-development).
   */
  dayPhrase?: string;
  entries: RosterEntry[];
  /**
   * Take a visit off the selected technician's day -- the "x" on each visit
   * (the office, 2026-10-02). Absent for a reader without `inspections:assign`,
   * and then there is no "x".
   */
  onRemoveStop?: (stop: AssignedStop, technician: RosterEntry, reason: string) => Promise<void>;
  onSelect: (technicianId: string | null) => void;
  /**
   * Take the map to one stop, without disturbing the technician selection.
   *
   * Separate from `onSelect` because the two mean different things: picking a
   * person frames their whole round, picking a stop moves to one address
   * inside it. The round stays selected either way, so the highlighting and
   * the drawn route survive the click.
   */
  onSelectStop?: (buildingId: string | null) => void;
  /**
   * The selected technician's day as their location trail read it: the visit
   * under way, when each stop ahead is reached, and how long each finished
   * visit took. From the timeline rather than the route, because only the
   * trail knows where they have actually been.
   */
  timeline?: TechnicianDayTimeline | null;
  /**
   * The selected technician's drive, once it has been worked out.
   *
   * When it exists the stops are listed in the order it recommends, with the
   * drive to each. Without it they are listed alphabetically, because
   * `scheduledAt` is a date with no clock value -- so an unordered day has no
   * order of its own, and inventing one would be a suggestion nobody made.
   */
  route?: TechnicianRoute | null;
  selectedId: string | null;
  /** The stop the map is currently showing, so the list can say which. */
  selectedStopBuildingId?: string | null;
}) {
  // Built once per render rather than per stop: the same answer for every row,
  // and rebuilding it inside the list would make it O(stops x refusals).
  const refused = offRoadNetwork(route);
  const unplaced = withoutLocation(route);
  const planned = isPlanned(route);
  const projection = timeline?.projection ?? null;

  if (!entries.length)
    return (
      <p className="text-muted-foreground p-4 text-sm">
        Nobody has work scheduled {dayPhrase} and no handset has reported a position.
      </p>
    );

  return (
    <ul className="divide-border divide-y">
      {entries.map((entry) => {
        const selected = entry.technicianId === selectedId;
        // Only the selected person's day is read closely enough to know where
        // they are; everyone else is a name and a count.
        const listings = selected
          ? listDay(entry.stops, route, projection?.current?.inspectionIds)
          : [];
        const here = listings.find((listing) => listing.role === 'CURRENT');
        // Jobber's own count, as its calendar shows the day: the visits done in
        // Jobber count as done too (2026-12-03).
        const jobberOnly = entry.jobberOnly ?? [];
        const total = entry.stops.length + jobberOnly.length;
        const finishedCount =
          entry.stops.filter((stop) => isFinishedStatus(stop.status)).length +
          jobberOnly.filter((visit) => visit.completed).length;
        const totals = historyTotals(timeline, listings);
        // The day as the inspections recorded it, preferred wherever it exists.
        const actual = selected ? actualVisits(entry.stops) : new Map<string, never>();
        const actualTotals = actualDayTotals(actual);
        const line = rosterLine(entry);
        return (
          <li key={entry.technicianId}>
            <button
              aria-pressed={selected}
              // The accent marks the open row (console-development); a grey
              // fill read the same as the hover.
              className={cn(
                'hover:bg-muted/60 focus-visible:ring-ring flex w-full items-start gap-3 px-4 py-3 text-left outline-none focus-visible:ring-2',
                selected && 'bg-highlight/10 hover:bg-highlight/10',
              )}
              // Clicking the selected row clears it, so the way out is the same
              // control as the way in rather than a separate "show all".
              onClick={() => onSelect(selected ? null : entry.technicianId)}
              type="button"
            >
              {/* As tall as the name's line: the dot stays beside the name
                  however many lines the row takes under it. */}
              <span className="flex h-5 shrink-0 items-center">
                <Dot phone={entry.phone} position={entry.position} />
              </span>
              <span className="min-w-0 flex-1">
                <span className="flex min-w-0 items-center gap-1.5">
                  <span className="truncate text-sm font-medium">{entry.displayName}</span>
                  {colors?.get(entry.technicianId) ? (
                    <span
                      aria-hidden
                      className="h-1 w-3.5 shrink-0 rounded-full"
                      style={{ backgroundColor: colors.get(entry.technicianId) }}
                      title="Their colour on the map"
                    />
                  ) : null}
                  {/* The count shares the name's line, not the whole row's
                      height: beside both lines it took a third of the width
                      the line under the name needs (see `LineParts`). */}
                  <span className="text-muted-foreground ml-auto shrink-0 pl-1.5 text-xs tabular-nums">
                    {total === 0
                      ? '—'
                      : finishedCount
                        ? `${finishedCount}/${total} done`
                        : `${total} ${total === 1 ? 'stop' : 'stops'}`}
                  </span>
                </span>
                <span className="text-muted-foreground block text-xs" title={line}>
                  {/* Where they are, when the trail puts them at one of the
                      day's properties -- the question somebody opening this
                      row is usually asking. */}
                  {here ? (
                    <>
                      <span className="text-foreground inline-block">
                        At {here.stop.propertyName}
                        {'\u00a0·'}
                      </span>{' '}
                    </>
                  ) : null}
                  {/* Said when the app is open but the location has stopped, so
                      nobody takes the pin for where they are now -- and, for
                      somebody not reporting, what their phone last said. */}
                  <LineParts line={line} />
                </span>
              </span>
            </button>

            {/* The day itself, revealed by selecting the person rather than
                listed for everybody at once. Five technicians with six stops
                each is thirty rows, and a panel that long stops being scannable
                — which is the only thing it is for. */}
            {selected ? (
              <div className="bg-muted/40 border-t px-4 py-2">
                <DayActions
                  entry={entry}
                  onAddVisit={onAddVisit}
                  onFocusTechnician={onFocusTechnician}
                />
                {entry.stops.length === 0 ? (
                  jobberOnly.length ? null : (
                    <p className="text-muted-foreground py-1 text-xs">
                      Nothing scheduled for this day.
                    </p>
                  )
                ) : (
                  <>
                    {/* Said plainly, because the alternative is a panel that
                        lists the day with no order and no explanation -- and
                        the reader has no way to tell that from the routing
                        service being down. Previously this case did not
                        surface at all: a position too far from any road was
                        quietly snapped to the nearest one that existed, and
                        the drive was reported as though it were real. */}
                    {route?.originOutsideServiceArea ? (
                      <p className="text-muted-foreground mb-2 text-xs">
                        No suggested order: the last reported position is not near any road we
                        can route on, so there is no start point to drive from.
                      </p>
                    ) : null}

                    {/* Said, because the map alone shows nothing: no line,
                        no numbers, and no way to tell an outage from a day
                        with nowhere left to go. */}
                    {routeNotDrawn(route) ? (
                      <p className="text-muted-foreground mb-2 text-xs">
                        No route line right now: the routing service did not answer, so the
                        stops below are in no particular order. It is asked again
                        automatically.
                      </p>
                    ) : null}

                    {planned && route ? (
                      <p className="text-muted-foreground mb-2 text-xs">
                        <span className="text-foreground font-medium">
                          {formatDuration(route.totalDurationSeconds)}
                        </span>{' '}
                        driving · {formatDistance(route.totalDistanceMeters)} · suggested order
                        {describeOrigin(route) ? <> {describeOrigin(route)}</> : null}
                      </p>
                    ) : null}

                    {/* The day so far from the inspections themselves: time on
                        site from Start to Submit, driving from one submission
                        to the next start. The location trail is the fallback
                        for a day nobody started in the app. */}
                    {actualTotals ? (
                      <p className="text-muted-foreground mb-2 text-xs">
                        <span className="text-foreground font-medium">
                          {actualTotals.submitted} done
                        </span>{' '}
                        · {formatDuration(actualTotals.onSiteSeconds)} on site ·{' '}
                        {formatDuration(actualTotals.driveSeconds)} driving ·{' '}
                        {formatDuration(actualTotals.totalSeconds)} total
                      </p>
                    ) : totals.finished ? (
                      <p className="text-muted-foreground mb-2 text-xs">
                        <span className="text-foreground font-medium">
                          {totals.finished} done
                        </span>
                        {totals.measured ? (
                          <>
                            {' '}
                            · {formatDuration(totals.totalSeconds)} total ·{' '}
                            {formatDuration(totals.driveSeconds)} driving ·{' '}
                            {formatDuration(totals.onSiteSeconds)} on site
                          </>
                        ) : (
                          ' · no time measured'
                        )}
                      </p>
                    ) : null}

                    <ol className="space-y-0.5">
                      {listings.map(({ stop, role, routeIndex }) => {
                        const finished = role === 'FINISHED';
                        const leg =
                          planned && routeIndex !== null ? route?.legs[routeIndex] : undefined;
                        const onSite = onSiteSeconds(projection, stop.inspectionId);
                        const arrival = arrivalTime(projection, stop.inspectionId);
                        const took = finished ? visitTimes(timeline, stop.inspectionId) : null;
                        const visit = actual.get(stop.inspectionId);
                        const offNetwork = refused.has(stop.inspectionId);
                        // Only a stop with a building can be shown on a map, so
                        // only that one becomes a control. The rest already say
                        // "not on the map"; making them look pressable and then
                        // doing nothing would be worse than leaving them plain.
                        const mappable = Boolean(stop.buildingId && onSelectStop);
                        const focused = Boolean(
                          stop.buildingId && stop.buildingId === selectedStopBuildingId,
                        );
                        // One element either way. Swapping the tag rather than
                        // nesting a button keeps the row's layout identical
                        // between the two cases.
                        const Row = mappable ? 'button' : 'span';
                        return (
                          <li
                            className={`flex gap-2 py-1 text-xs leading-snug ${finished ? 'opacity-60' : ''}`}
                            key={stop.inspectionId}
                          >
                            {/* A tick for what is done, the route's number for
                                what is left. Numbers only where there is a
                                route: a bare list with numbers on it would read
                                as an order somebody chose. */}
                            {finished ? (
                              <CheckIcon
                                aria-label="Done"
                                className="text-muted-foreground mt-0.5 size-3 shrink-0"
                              />
                            ) : planned ? (
                              <span className="text-muted-foreground w-3 shrink-0 tabular-nums">
                                {routeIndex !== null ? routeIndex + 1 : ''}
                              </span>
                            ) : null}
                            <Row
                              {...(mappable
                                ? {
                                    'aria-pressed': focused,
                                    onClick: () =>
                                      onSelectStop?.(focused ? null : (stop.buildingId ?? null)),
                                    type: 'button' as const,
                                  }
                                : {})}
                              className={`min-w-0 flex-1 text-left ${
                                mappable
                                  ? 'hover:text-foreground focus-visible:ring-ring cursor-pointer rounded-sm outline-none focus-visible:ring-2'
                                  : ''
                              }`}
                            >
                              {/* Green is the next stop on the map's pin; here
                                  the word "Next" says it, in the console's label
                                  style, so the list has no coloured words
                                  (console-development). The stop the map is
                                  showing is underlined. */}
                              <span
                                className={`flex items-center gap-1 font-medium ${
                                  finished ? 'text-muted-foreground' : ''
                                } ${focused ? 'underline underline-offset-2' : ''}`}
                              >
                                {role === 'CURRENT' ? (
                                  <MapPinIcon aria-label="Here now" className="size-3 shrink-0" />
                                ) : null}
                                <span className="min-w-0 truncate">{stop.propertyName}</span>
                                {role === 'NEXT' ? <span className={SECTION_LABEL}>Next</span> : null}
                              </span>
                              <span className="text-muted-foreground block">
                                {/* The type carries more weight than the status
                                    it sits beside: it is what separates two
                                    visits to the same address, and at the same
                                    colour the pair read as one grey blob. */}
                                <span className={finished ? '' : 'text-foreground'}>
                                  {typeTitle(stop.inspectionType)}
                                </span>{' '}
                                · {statusLabel(stop.status)}
                                {/* Said rather than left as a pin that never
                                    highlights: the technician still has to go,
                                    the address simply is not on the map. */}
                                {stop.buildingId ? null : ' · not on the map'}
                                {/* A building, never placed: no line will ever
                                    reach it until its address is. */}
                                {stop.buildingId && unplaced.has(stop.inspectionId)
                                  ? ' · no location on file'
                                  : null}
                                {/* A different fault from having no
                                    coordinate: this one has a position and it
                                    is nowhere a road reaches, which usually
                                    means the address geocoded badly. */}
                                {offNetwork ? ' · off the road network' : null}
                              </span>
                              {/* How the visit went, from its own start and
                                  submission; the trail's estimate otherwise. */}
                              {visit ? (
                                <span className="text-muted-foreground block tabular-nums">
                                  {visit.driveSeconds !== null
                                    ? `${formatDuration(visit.driveSeconds)} drive${
                                        visit.fromPropertyName ? ` from ${visit.fromPropertyName}` : ''
                                      } · `
                                    : ''}
                                  {visit.onSiteSeconds !== null
                                    ? `${formatDuration(visit.onSiteSeconds)} on site${visit.inProgress ? ' so far' : ''}`
                                    : ''}
                                </span>
                              ) : took ? (
                                <span className="text-muted-foreground block tabular-nums">
                                  {took.driveSeconds !== null
                                    ? `${formatDuration(took.driveSeconds)} drive · `
                                    : ''}
                                  {formatDuration(took.onSiteSeconds)} on site ·{' '}
                                  {formatDuration(took.totalSeconds)} total
                                </span>
                              ) : null}
                            </Row>
                            {finished ? (
                              <span className="text-muted-foreground shrink-0 text-right tabular-nums">
                                {businessTimeOfDay(stop.finishedAt)
                                  ? `Done ${businessTimeOfDay(stop.finishedAt)}`
                                  : 'Done'}
                                {/* In Texas time, like every clock on the map. */}
                                {visit ? (
                                  <span className="block">Started {businessTimeOfDay(visit.startedAt)}</span>
                                ) : null}
                              </span>
                            ) : visit?.inProgress ? (
                              <span className="text-foreground shrink-0 text-right tabular-nums">
                                Started {businessTimeOfDay(visit.startedAt)}
                              </span>
                            ) : onSite !== null ? (
                              /* The stop they are at has no drive left and no
                                 arrival to wait for -- only how long they have
                                 been there, which is what the times after it
                                 are counted from. */
                              <span className="text-foreground shrink-0 text-right tabular-nums">
                                on site {formatDuration(onSite)}
                              </span>
                            ) : leg ? (
                              <span className="text-muted-foreground shrink-0 text-right tabular-nums">
                                {formatDuration(leg.durationSeconds)}
                                {/* When they are expected there, recomputed from
                                    where they are on every refresh. Absent for a
                                    stop already behind them. */}
                                {arrival ? (
                                  <span className="text-foreground block">{arrival}</span>
                                ) : null}
                              </span>
                            ) : null}
                            {onRemoveStop && !finished ? (
                              <RemoveStopButton
                                onRemove={(chosen, reason) => onRemoveStop(chosen, entry, reason)}
                                stop={stop}
                                technicianName={entry.displayName}
                              />
                            ) : null}
                          </li>
                        );
                      })}
                    </ol>

                    {/* What the times are, from whichever router drew them:
                        Google's include traffic, the fallback's describe an
                        empty road. Only beside times that exist. */}
                    {actualTotals ? (
                      <p className="text-muted-foreground mt-2 text-[11px]">
                        Times on site run from Start to Submit in the app; driving from one
                        submission to the next start. Texas time.
                      </p>
                    ) : null}
                    {planned && timingNote(route) ? (
                      <p className="text-muted-foreground mt-2 text-[11px]">{timingNote(route)}</p>
                    ) : null}
                  </>
                )}
                {jobberOnly.length ? (
                  <JobberOnlyList
                    onSelectStop={onSelectStop}
                    selectedStopBuildingId={selectedStopBuildingId}
                    visits={jobberOnly}
                  />
                ) : null}
              </div>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}
