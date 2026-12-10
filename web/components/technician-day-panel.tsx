'use client';

import type {
  AssignedStop,
  DayStretch,
  JobberOnlyStop,
  TechnicianDayTimeline,
  TechnicianRoute,
} from '@texasrenters/shared';
import { OFFICE_HOURS_END_MINUTE, officeClock } from '@texasrenters/shared';
import {
  CheckIcon,
  ChevronLeftIcon,
  LocateFixedIcon,
  LocateIcon,
  MapPinIcon,
  NavigationIcon,
  PlusIcon,
  RouteIcon,
  TriangleAlertIcon,
} from 'lucide-react';

import { SECTION_LABEL } from '@/components/panel';
import { RemoveStopButton } from '@/components/remove-stop-button';
import { DayReadingFigures, DayReadingList } from '@/components/technician-day-reading';
import { STATUS_MAP } from '@/components/status-badge';
import { StatusChip } from '@/components/technician-status-chip';
import type { RosterEntry } from '@/components/technician-roster';
import { Button } from '@/components/ui/button';
import { INSPECTION_TYPE_CHILDREN } from '@/lib/admin-navigation';
import { businessTimeOfDay } from '@/lib/clock';
import { HERE_NOW_MS, readDay } from '@/lib/day-reading';
import { formatDistance, formatDuration, humanize, initials } from '@/lib/format';
import {
  actualDayTotals,
  actualVisits,
  arrivalTime,
  describeOrigin,
  isPlanned,
  listDay,
  offRoadNetwork,
  routeNotDrawn,
  timingNote,
  visitTimes,
  withoutLocation,
  type DayStopListing,
} from '@/lib/route-plan';
import type { Motion } from '@/lib/technician-motion';
import {
  dayProgress,
  firstName,
  hasFreshPosition,
  lastFinishedVisit,
  statusChip,
  statusDetail,
  statusFix,
  statusReasons,
  type RowStatus,
} from '@/lib/technician-status';
import { trackingProblem, trackingSummary } from '@/lib/tracking-status';
import { cn } from '@/lib/utils';

/** A route shorter than this is no drive at all: the stops left are where they stand. */
const NOTHING_TO_DRIVE_METERS = 50;

/**
 * One technician's day, in place of the list they were picked from
 * (2026-12-09).
 *
 * It was three things stacked in a 280 pixel column: a card of figures, the
 * row with a line cut off mid-word, and the day's stops under it with Jobber's
 * visits in a second list below -- so "4/6 done" sat over a list of four, and
 * the phone's own reason for giving no location was a tooltip.
 *
 * One panel now. Who and how they are doing, in the status every other part of
 * the map uses; what the phone says, in full; the day's four figures; and one
 * timeline with every visit on it in the order it happened or will, Jobber's
 * among them, so the count at the top is the count of the rows under it.
 */

const typeTitle = (type: string) =>
  INSPECTION_TYPE_CHILDREN.find((child) => child.type === type)?.title ?? humanize(type);
const statusLabel = (status: string) => STATUS_MAP[status]?.label ?? humanize(status);

/**
 * A length of time for the four figures, where there are 79 pixels to say it
 * in: "33 min", then "1 h 30". Written out, "1 hr 30 min" ran under the figure
 * beside it (seen on the page, 2026-12-09).
 */
function figureDuration(seconds: number) {
  const minutes = Math.max(1, Math.round(seconds / 60));
  if (minutes < 60) return `${minutes} min`;
  return `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, '0')}`;
}

/** One figure of the four, and what it is. */
function Figure({ label, value, title }: { label: string; value: string; title?: string }) {
  return (
    <div className="min-w-0" title={title}>
      <div className="font-mono text-sm font-medium tabular-nums whitespace-nowrap">{value}</div>
      {/* Wraps inside its own quarter of the strip: "Between visits" ran on
          into "Finish" when it was kept to one line (production, 2026-12-10). */}
      <div className={`${SECTION_LABEL} mt-0.5 leading-tight break-words`}>{label}</div>
    </div>
  );
}

/** The mark at the head of a row: a tick, a number, where they are, or Jobber's square. */
function Marker({ kind, order }: { kind: 'DONE' | 'NEXT' | 'AHEAD' | 'HERE' | 'JOBBER' | 'ROAD' | 'PLAIN'; order?: number }) {
  if (kind === 'DONE')
    return (
      <span className="bg-map-route-done mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full text-white">
        <CheckIcon aria-label="Done" className="size-3" strokeWidth={3} />
      </span>
    );
  if (kind === 'HERE')
    return (
      <span className="bg-map-technician mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full text-white">
        <MapPinIcon aria-label="Here now" className="size-3" strokeWidth={2.5} />
      </span>
    );
  if (kind === 'ROAD')
    return (
      <span className="border-map-technician text-map-technician mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full border-2">
        <NavigationIcon aria-hidden className="size-2.5" strokeWidth={3} />
      </span>
    );
  if (kind === 'JOBBER')
    return (
      <span
        aria-hidden
        className="border-map-route mx-px mt-1 block size-[18px] shrink-0 rounded-[4px] border-2"
      />
    );
  if (kind === 'PLAIN')
    return <span aria-hidden className="border-border mt-0.5 block size-5 shrink-0 rounded-full border" />;
  return (
    <span
      className={cn(
        'mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full text-[11px] font-bold text-white tabular-nums',
        kind === 'NEXT' ? 'bg-map-route-next' : 'bg-map-route',
      )}
    >
      {order}
    </span>
  );
}

/** "JOBBER": a visit that is on their day in Jobber and is not one of their stops here. */
function JobberTag() {
  return (
    <span className="border-border text-muted-foreground ml-1.5 rounded border px-1 py-px align-middle font-mono text-[9.5px] font-semibold tracking-wide">
      JOBBER
    </span>
  );
}

/** Whether a time of day in Texas is after the office closes. */
const afterHours = (iso: string | null | undefined) =>
  Boolean(iso) && officeClock(Date.parse(iso!)).minute >= OFFICE_HOURS_END_MINUTE;

export function TechnicianDayPanel({
  color = null,
  dateLabel,
  entry,
  following = false,
  live = true,
  motion = null,
  now,
  onAddVisit,
  onBack,
  onFocusTechnician,
  onRemoveStop,
  onSelectStop,
  onOpenToday,
  onShowStop,
  onLocateFromStop,
  route = null,
  selectedStopBuildingId = null,
  status,
  timeline = null,
}: {
  /** Their colour on the map: the ring round their initials. */
  color?: string | null;
  /** The day being looked at, as the date control shows it. */
  dateLabel: string;
  entry: RosterEntry;
  /** The map is following them now. */
  following?: boolean;
  /** The day shown is today. */
  live?: boolean;
  motion?: Motion | null;
  now: number;
  onAddVisit?: (entry: RosterEntry) => void;
  /** Back to everybody. */
  onBack: () => void;
  onFocusTechnician?: (technicianId: string) => void;
  onRemoveStop?: (stop: AssignedStop, technician: RosterEntry, reason: string) => Promise<void>;
  onSelectStop?: (buildingId: string | null) => void;
  /** Back to today, from a day that is over: where they are now belongs to it. */
  onOpenToday?: () => void;
  /** A stop picked in the day's list, to open on the map. */
  onShowStop?: (stretch: DayStretch) => void;
  /** Make a stop a property's location. Absent for somebody who may not change a property. */
  onLocateFromStop?: (stop: AssignedStop, segmentId: string) => Promise<void>;
  route?: TechnicianRoute | null;
  selectedStopBuildingId?: string | null;
  status: RowStatus;
  timeline?: TechnicianDayTimeline | null;
}) {
  const name = firstName(entry.displayName);
  const projection = timeline?.projection ?? null;
  const current = projection?.current ?? null;
  const listings = listDay(entry.stops, route, current?.inspectionIds);
  const planned = isPlanned(route);
  const refused = offRoadNetwork(route);
  const unplaced = withoutLocation(route);
  const actual = actualVisits(entry.stops, now);
  const actualTotals = actualDayTotals(actual);
  const jobberOnly = entry.jobberOnly ?? [];
  const jobberDone = jobberOnly.filter((visit) => visit.completed);
  const jobberOpen = jobberOnly.filter((visit) => !visit.completed);
  const { done, total } = dayProgress(entry);

  /** The last visit they finished, for a route started there (2026-12-10). */
  const lastDone = lastFinishedVisit(entry.stops);
  const finished = listings.filter((listing) => listing.role === 'FINISHED');
  const ahead = listings.filter((listing) => listing.role !== 'FINISHED');
  const here = ahead.find((listing) => listing.role === 'CURRENT') ?? null;
  const next = ahead.find((listing) => listing.role === 'NEXT') ?? null;
  const arrivals = new Map((projection?.arrivals ?? []).map((each) => [each.inspectionId, each]));

  /**
   * Whether GPS measured the day. "Driving" is a claim about a drive, and only
   * a trail of positions can make it; without one the time from one Submit to
   * the next Start is all that is known, and it is called that.
   */
  const measuredByGps = Boolean(timeline && timeline.totals.shiftSeconds > 0);
  const onSite = actualTotals?.onSiteSeconds ?? (measuredByGps ? timeline!.totals.onSiteSeconds : null);
  const between = measuredByGps
    ? { label: 'Driving', seconds: timeline!.totals.travellingSeconds }
    : actualTotals
      ? { label: 'Between visits', seconds: actualTotals.driveSeconds }
      : null;
  const unaccounted = timeline
    ? Math.max(
        0,
        timeline.totals.shiftSeconds - timeline.totals.onSiteSeconds - timeline.totals.travellingSeconds,
      )
    : 0;

  /**
   * The day by the timesheet's rule (2026-12-10): the four kinds of time and
   * the day in order. Null with no positions that day, when the panel reads
   * the app's Start and Submit as it did before.
   */
  const reading = timeline?.reading?.stretches.length ? timeline.reading : null;
  const items = reading ? readDay(reading, entry.stops) : [];
  const lastItem = items[items.length - 1];
  const hereByGps = Boolean(
    reading &&
      live &&
      lastItem?.type === 'visit' &&
      status !== 'LIVE_DRIVING' &&
      now - Date.parse(lastItem.endedAt) < HERE_NOW_MS,
  );
  const shownPlaces = new Set(reading?.places.map((place) => place.id) ?? []);
  const lastAtWork = reading ? reading.stretches[reading.stretches.length - 1]!.endedAt : null;
  const underWay = here || [...actual.values()].some((visit) => visit.inProgress) ? 1 : 0;

  const finishAt = projection?.projectedFinishAt ?? null;
  const nothingLeft = total > 0 && done === total;
  const finish = nothingLeft ? 'Done' : (businessTimeOfDay(finishAt) ?? '–');
  const leftInOrder = projection?.stopsRemaining ?? 0;
  const perVisit = projection ? formatDuration(projection.perVisitSeconds) : null;

  const followable = hasFreshPosition(status);
  const detail = statusDetail(entry, status, motion, now);
  const tracking = entry.phone?.tracking ?? entry.position?.tracking ?? null;
  const problem = trackingProblem(tracking);
  const phone = trackingSummary(tracking);
  const reasons = statusReasons(entry, status, now, {
    nextStopName: next?.stop.propertyName,
    currentStopName: here?.stop.propertyName,
  });
  /**
   * Loud for a phone that is at work and giving no location; plain when it
   * stopped by the office's own rule, which is nothing to fix.
   */
  const callOut = status === 'APP_OPEN' && problem?.tone !== 'advice';
  const fix = statusFix(entry);

  const stopRow = ({ stop, role, routeIndex }: DayStopListing) => {
    const done = role === 'FINISHED';
    const leg = planned && routeIndex !== null ? route?.legs[routeIndex] : undefined;
    const arrival = arrivals.get(stop.inspectionId);
    const visit = actual.get(stop.inspectionId);
    const took = done ? visitTimes(timeline, stop.inspectionId) : null;
    const isHere = role === 'CURRENT';
    const mappable = Boolean(stop.buildingId && onSelectStop);
    const focused = Boolean(stop.buildingId && stop.buildingId === selectedStopBuildingId);
    const Row = mappable ? 'button' : 'span';
    const onSiteFor = visit?.onSiteSeconds ?? took?.onSiteSeconds ?? null;
    const hereFor = isHere ? (current?.onSiteSeconds ?? null) : null;
    // To the next stop, from where they are now; to the rest, the leg itself.
    const drive =
      role === 'NEXT' && arrival ? arrival.driveSeconds : leg ? leg.durationSeconds : null;

    return (
      <li className="flex gap-2.5 py-2" key={stop.inspectionId}>
        <Marker
          kind={
            done
              ? 'DONE'
              : isHere
                ? 'HERE'
                : planned && routeIndex !== null
                  ? role === 'NEXT'
                    ? 'NEXT'
                    : 'AHEAD'
                  : 'PLAIN'
          }
          order={routeIndex !== null ? routeIndex + 1 : undefined}
        />
        <Row
          {...(mappable
            ? {
                'aria-pressed': focused,
                onClick: () => onSelectStop?.(focused ? null : (stop.buildingId ?? null)),
                type: 'button' as const,
              }
            : {})}
          className={cn(
            'min-w-0 flex-1 text-left',
            mappable &&
              'hover:text-foreground focus-visible:ring-ring cursor-pointer rounded-sm outline-none focus-visible:ring-2',
          )}
        >
          <span
            className={cn(
              'block text-[13px] leading-snug font-semibold break-words',
              done && 'text-muted-foreground',
              focused && 'underline underline-offset-2',
            )}
          >
            {stop.propertyName}
            {isHere ? (
              <span className="text-map-technician ml-1.5 text-[10px] font-bold tracking-wider">HERE NOW</span>
            ) : null}
            {role === 'NEXT' ? (
              <span className="text-map-route-next ml-1.5 text-[10px] font-bold tracking-wider">NEXT</span>
            ) : null}
          </span>
          <span className="text-muted-foreground mt-0.5 block text-xs leading-snug">
            <span className={done ? '' : 'text-foreground'}>{typeTitle(stop.inspectionType)}</span> ·{' '}
            {statusLabel(stop.status)}
            {done && onSiteFor !== null ? ` · ${formatDuration(onSiteFor)} on site` : null}
            {/* Handed in with no Start: closed in Jobber or by the office. */}
            {done && !visit ? ' · not started in the app' : null}
            {isHere && hereFor !== null ? ` · ${formatDuration(hereFor)} on site so far` : null}
            {/* Started and not handed in. Where they are is known to be
                somewhere else, so the Start says nothing about being on site
                there (production, 2026-12-10: "32 min on site so far" at a
                property 94 km from the one they were at). */}
            {!isHere && visit?.inProgress && visit.onSiteSeconds !== null
              ? current
                ? ' · started in the app, not handed in'
                : ` · ${formatDuration(visit.onSiteSeconds)} on site so far`
              : null}
            {/* Left behind: a visit at another property was finished after
                the Start, so the time here is not known (2026-12-10). */}
            {!isHere && visit?.inProgress && visit.leftFor
              ? ` · started in the app, not handed in; ${visit.leftFor.propertyName} was finished after it, at ${businessTimeOfDay(visit.leftFor.finishedAt)}`
              : null}
            {stop.buildingId ? null : ' · not on the map'}
            {stop.buildingId && unplaced.has(stop.inspectionId) ? ' · no location on file' : null}
            {refused.has(stop.inspectionId) ? ' · off the road network' : null}
          </span>
          {isHere && current?.source === 'APP' ? (
            <span className="text-muted-foreground mt-0.5 block text-xs leading-snug">
              Known from Start in the app, not from GPS
            </span>
          ) : null}
          {/* What came before the visit: a drive when GPS measured one, and
              otherwise only the time since the last one was handed in. */}
          {done && took && took.driveSeconds !== null ? (
            <span className="text-muted-foreground mt-0.5 block text-xs leading-snug tabular-nums">
              {formatDuration(took.driveSeconds)} drive to it
            </span>
          ) : done && visit && visit.driveSeconds !== null ? (
            <span className="text-muted-foreground mt-0.5 block text-xs leading-snug tabular-nums">
              {formatDuration(visit.driveSeconds)} after
              {visit.fromPropertyName ? ` ${visit.fromPropertyName}` : ' the last visit'}
            </span>
          ) : null}
        </Row>
        <span className="text-muted-foreground shrink-0 text-right text-xs leading-snug tabular-nums">
          {done ? (
            visit && visit.submittedAt ? (
              <>
                <span className="block">{businessTimeOfDay(visit.startedAt)}</span>
                <span className="block">to {businessTimeOfDay(visit.submittedAt)}</span>
              </>
            ) : (
              <>
                <span className="block">Done</span>
                {businessTimeOfDay(stop.finishedAt) ? (
                  <span className="block">{businessTimeOfDay(stop.finishedAt)}</span>
                ) : null}
              </>
            )
          ) : visit?.inProgress ? (
            <>
              <span className="block">Started</span>
              <span className="text-foreground block">{businessTimeOfDay(visit.startedAt)}</span>
            </>
          ) : isHere && current ? (
            <>
              <span className="block">Arrived</span>
              <span className="text-foreground block">{businessTimeOfDay(current.arrivedAt)}</span>
            </>
          ) : drive !== null ? (
            <>
              <span className="block">{formatDuration(drive)} drive</span>
              {arrival ? (
                // Past six in the evening the day has run over, and the time says so.
                <span
                  className={cn('block', afterHours(arrival.arriveAt) ? 'text-warning font-medium' : 'text-foreground')}
                >
                  {arrivalTime(projection, stop.inspectionId)}
                </span>
              ) : null}
            </>
          ) : null}
        </span>
        {onRemoveStop && !done ? (
          <RemoveStopButton
            onRemove={(chosen, reason) => onRemoveStop(chosen, entry, reason)}
            stop={stop}
            technicianName={entry.displayName}
          />
        ) : null}
      </li>
    );
  };

  const jobberRow = (visit: JobberOnlyStop) => {
    const mappable = Boolean(visit.buildingId && onSelectStop);
    const focused = Boolean(visit.buildingId && visit.buildingId === selectedStopBuildingId);
    const Row = mappable ? 'button' : 'span';
    return (
      <li className="flex gap-2.5 py-2" key={visit.jobberVisitId}>
        <Marker kind={visit.completed ? 'DONE' : 'JOBBER'} />
        <Row
          {...(mappable
            ? {
                'aria-pressed': focused,
                onClick: () => onSelectStop?.(focused ? null : visit.buildingId),
                type: 'button' as const,
              }
            : {})}
          className={cn(
            'min-w-0 flex-1 text-left',
            mappable &&
              'hover:text-foreground focus-visible:ring-ring cursor-pointer rounded-sm outline-none focus-visible:ring-2',
          )}
        >
          <span
            className={cn(
              'block text-[13px] leading-snug font-semibold break-words',
              visit.completed && 'text-muted-foreground',
              focused && 'underline underline-offset-2',
            )}
          >
            {visit.propertyName}
            <JobberTag />
          </span>
          <span className="text-muted-foreground mt-0.5 block text-xs leading-snug">
            {[
              visit.title ? `${visit.title}${visit.jobNumber ? ` · #${visit.jobNumber}` : ''}` : null,
              visit.completed ? 'closed in Jobber' : null,
              visit.why,
              visit.completed
                ? null
                : visit.buildingId
                  ? 'on the map, not in the drive order'
                  : 'not on the map',
            ]
              .filter(Boolean)
              .join(' · ')}
          </span>
        </Row>
        {visit.completed ? (
          <span className="text-muted-foreground shrink-0 text-right text-xs leading-snug">Done</span>
        ) : null}
      </li>
    );
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center justify-between gap-2 border-b py-1 pr-3 pl-1">
        <Button onClick={onBack} size="sm" type="button" variant="ghost">
          <ChevronLeftIcon aria-hidden />
          All technicians
        </Button>
        <span className="text-muted-foreground text-xs tabular-nums">{dateLabel}</span>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="space-y-3 border-b px-3 py-3">
          <div className="flex items-start gap-3">
            <span
              aria-hidden
              className="bg-muted flex size-11 shrink-0 items-center justify-center rounded-full border-[3px] text-sm font-bold"
              style={{ borderColor: color ?? 'var(--border)' }}
              title={color ? 'Their colour on the map' : undefined}
            >
              {initials(entry.displayName)}
            </span>
            <div className="min-w-0 flex-1 space-y-1">
              <div className="text-base leading-tight font-semibold break-words">{entry.displayName}</div>
              {live ? (
                <>
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <StatusChip label={statusChip(status, entry.position, now)} status={status} />
                    {detail ? <span className="text-muted-foreground text-xs tabular-nums">{detail}</span> : null}
                  </div>
                  {phone ? <div className="text-muted-foreground text-xs leading-snug break-words">{phone}</div> : null}
                </>
              ) : (
                // A day that is over: what their phone is doing now is today's.
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <span className="bg-muted rounded-full border px-2 py-0.5 text-xs font-medium">Day over</span>
                  {lastAtWork ? (
                    <span className="text-muted-foreground text-xs tabular-nums">
                      Last at work {businessTimeOfDay(lastAtWork)}
                    </span>
                  ) : null}
                </div>
              )}
            </div>
          </div>

          {/* Why there is no arrow, speed or heading, in the phone's own
              words and in full: the question the map was opened with on
              2026-12-08, and it was a tooltip. */}
          {!live ? (
            <p className="text-muted-foreground text-xs leading-relaxed">
              Where {name} is now belongs to today, not to this day.
              {onOpenToday ? (
                <>
                  {' '}
                  <button
                    className="text-foreground font-semibold underline-offset-2 hover:underline"
                    onClick={onOpenToday}
                    type="button"
                  >
                    Open today
                  </button>
                </>
              ) : null}
            </p>
          ) : callOut ? (
            <div className="border-warning/50 bg-warning/10 rounded-md border px-3 py-2.5" role="status">
              <p className="flex items-start gap-2 text-[13px] leading-snug font-semibold">
                <TriangleAlertIcon aria-hidden className="text-warning mt-0.5 size-4 shrink-0" />
                <span>{reasons[0]}</span>
              </p>
              <p className="text-muted-foreground mt-1.5 text-xs leading-relaxed">
                So there is no arrow, speed or heading for {name}
                {entry.position ? '' : ', and no position has ever arrived from this phone'}.
                {fix ? ` ${fix}` : ''} {name} shows as Live when the next position arrives.
              </p>
              {reasons.slice(1).map((reason) => (
                <p className="mt-1.5 text-xs leading-relaxed" key={reason}>
                  {reason}
                </p>
              ))}
            </div>
          ) : reasons.length || (problem && status !== 'NEVER_SIGNED_IN') ? (
            <div className="text-muted-foreground space-y-1 text-xs leading-relaxed">
              {reasons.map((reason) => (
                <p key={reason}>{reason}</p>
              ))}
              {problem && !reasons.includes(problem.message) && status !== 'NEVER_SIGNED_IN' ? (
                <p className={problem.tone === 'warning' ? 'text-foreground' : undefined}>{problem.message}</p>
              ) : null}
            </div>
          ) : null}

          {onFocusTechnician || onAddVisit ? (
            <div className="grid grid-cols-2 gap-2">
              {onFocusTechnician ? (
                <Button
                  aria-pressed={live && followable ? following : undefined}
                  disabled={!(live && followable) && total === 0 && !reading}
                  className="min-w-0"
                  onClick={() => onFocusTechnician(entry.technicianId)}
                  type="button"
                  variant={followable && following ? 'default' : 'outline'}
                >
                  {live && followable ? (
                    following ? (
                      <LocateFixedIcon aria-hidden />
                    ) : (
                      <LocateIcon aria-hidden />
                    )
                  ) : (
                    <RouteIcon aria-hidden />
                  )}
                  {/* An old position is not followed: the map frames the day
                      instead of flying to where they were last week. Nor is
                      today's, on a day that is over. */}
                  {/* Short enough for half the panel, beside "Add visit": "Show
                      <name>’s Wed, Dec 9" ran under it, and "Show Wed, De…" and
                      "Following on m…" were cut off (production, 2026-12-10).
                      The panel already names who and which day. */}
                  <span className="truncate">
                    {live && followable ? (following ? 'Following' : 'Follow') : 'Show day'}
                  </span>
                </Button>
              ) : null}
              {onAddVisit ? (
                <Button className="min-w-0" onClick={() => onAddVisit(entry)} type="button" variant="outline">
                  <PlusIcon aria-hidden />
                  Add visit
                </Button>
              ) : null}
            </div>
          ) : null}
        </div>

        <div className="space-y-2.5 border-b px-3 py-3">
          {reading ? (
            <>
              <div className="flex items-baseline justify-between gap-2 text-xs">
                <span className="font-medium tabular-nums">
                  {total ? `${done} of ${total} done` : 'Nothing booked'}
                  {live && underWay ? ` · ${underWay} under way` : ''}
                </span>
                <span className="text-muted-foreground tabular-nums">
                  {live
                    ? nothingLeft
                      ? 'All done'
                      : `Finish, est. ${finish}`
                    : lastAtWork
                      ? `Last at work ${businessTimeOfDay(lastAtWork)}`
                      : null}
                </span>
              </div>
              <DayReadingFigures live={live} reading={reading} />
            </>
          ) : (
          <>
          <div className="grid grid-cols-4 gap-2">
            <Figure label="Done" value={total ? `${done} of ${total}` : '–'} />
            <Figure
              label="On site"
              title={onSite === null ? undefined : formatDuration(onSite)}
              // Nought is nothing known: every Start was left behind
              // (2026-12-10), and `figureDuration` would call it a minute.
              value={onSite === null || onSite <= 0 ? '–' : figureDuration(onSite)}
            />
            <Figure
              label={between?.label ?? 'Driving'}
              title={
                between?.label === 'Between visits'
                  ? 'From one Submit to the next Start, whatever happened in it'
                  : undefined
              }
              // Nought is nothing measured yet, and `formatDuration` would
              // call it a minute.
              value={between && between.seconds > 0 ? figureDuration(between.seconds) : '–'}
            />
            <Figure label={nothingLeft ? 'Finish' : 'Finish, est.'} value={live ? finish : nothingLeft ? 'Done' : '–'} />
          </div>
          {total ? (
            <div
              aria-label={`${done} of ${total} done`}
              className="bg-muted h-1.5 overflow-hidden rounded-full"
              role="img"
            >
              <div className="bg-map-technician h-full" style={{ width: `${Math.round((done / total) * 100)}%` }} />
            </div>
          ) : null}

          </>
          )}
          {live && !nothingLeft && afterHours(finishAt) ? (
            <p className="border-l-warning border-l-2 py-0.5 pl-2 text-xs leading-relaxed" role="status">
              <span className="font-medium">Finish is after office hours (6 PM):</span>{' '}
              {leftInOrder === 0
                ? 'the last visit is still under way'
                : `${leftInOrder} ${leftInOrder === 1 ? 'visit' : 'visits'} left${perVisit ? ` at ${perVisit} each` : ''}`}
              .
              {jobberOpen.length
                ? ` The Jobber ${jobberOpen.length === 1 ? 'visit' : 'visits'} below ${
                    jobberOpen.length === 1 ? 'has' : 'have'
                  } no place in the order, so ${jobberOpen.length === 1 ? 'it is' : 'they are'} not in this time.`
                : ''}
            </p>
          ) : null}

          {reading ? null : (
          <>
          {!measuredByGps && actualTotals ? (
            <p className="text-muted-foreground text-xs leading-relaxed">
              No GPS {live ? 'today' : 'that day'}, so driving is not measured. Between visits is the time from
              one Submit to the next Start, whatever happened in it.
            </p>
          ) : null}
          {!measuredByGps && !actualTotals && total ? (
            <p className="text-muted-foreground text-xs leading-relaxed">
              No position and no Start in the app {live ? 'today' : 'that day'}, so there is no time to measure.
            </p>
          ) : null}
          {measuredByGps && !actualTotals && unaccounted > 60 ? (
            <p className="text-muted-foreground text-xs leading-relaxed">
              {formatDuration(unaccounted)} unaccounted: the positions went quiet for longer than either a visit
              or a drive can explain.
            </p>
          ) : null}
          </>
          )}
          {timeline?.untimedInspectionIds.length ? (
            <p className="text-muted-foreground text-xs leading-relaxed">
              {timeline.untimedInspectionIds.length} stop
              {timeline.untimedInspectionIds.length === 1 ? '' : 's'} could not be timed: no location on file
              to measure against.
            </p>
          ) : null}
        </div>

        <div className="px-3 py-2">
          {route?.originOutsideServiceArea ? (
            <p className="text-muted-foreground mb-1 text-xs leading-relaxed">
              No suggested order: the last reported position is not near any road we can route on, so there
              is no start point to drive from.
            </p>
          ) : null}
          {routeNotDrawn(route) ? (
            <p className="text-muted-foreground mb-1 text-xs leading-relaxed">
              No route line right now: the routing service did not answer, so the stops below are in no
              particular order. It is asked again automatically.
            </p>
          ) : null}

          {/* The drive still ahead, and where it is measured from: a route
              from the office and one from where they are standing are
              different claims. Only beside an order that exists. */}
          {planned && route ? (
            route.totalDistanceMeters < NOTHING_TO_DRIVE_METERS ? (
              // The stops still to do are where they are standing: production,
              // 2026-12-10, said "1 min driving · 0.0 km" for it.
              <p className="text-muted-foreground mb-1 text-xs leading-relaxed">
                No driving left: what is still to do in this app is where they are.
              </p>
            ) : (
              <p className="text-muted-foreground mb-1 text-xs leading-relaxed">
                <span className="text-foreground font-medium">{formatDuration(route.totalDurationSeconds)}</span>{' '}
                driving · {formatDistance(route.totalDistanceMeters)} · suggested order
                {describeOrigin(route) ? ` ${describeOrigin(route)}` : ''}
              </p>
            )
          ) : null}

          {total === 0 ? (
            <p className="text-muted-foreground py-1 text-xs">Nothing scheduled for this day.</p>
          ) : (
            <ol className="divide-border divide-y">
              {reading ? (
                <DayReadingList
                  here={hereByGps}
                  items={items}
                  live={live}
                  name={name}
                  now={now}
                  onLocateFromStop={onLocateFromStop}
                  onSelectStop={onSelectStop}
                  onShowStop={onShowStop}
                  reading={reading}
                  selectedStopBuildingId={selectedStopBuildingId}
                  untimedInspectionIds={new Set(timeline?.untimedInspectionIds ?? [])}
                />
              ) : (
                finished.map(stopRow)
              )}
              {/* Jobber's done visits the day could not place. */}
              {(reading
                ? jobberDone.filter((visit) => !(visit.buildingId && shownPlaces.has(visit.buildingId)))
                : jobberDone
              ).map(jobberRow)}
              {/* Between the day so far and the day ahead: where they are when
                  that is on the road rather than at one of the stops. */}
              {live && status === 'LIVE_DRIVING' && !here && !hereByGps ? (
                <li className="flex gap-2.5 py-2">
                  <Marker kind="ROAD" />
                  <span className="min-w-0 flex-1">
                    <span className="text-map-technician block text-[13px] leading-snug font-semibold">
                      On the road now
                    </span>
                    {next && arrivals.get(next.stop.inspectionId) ? (
                      <span className="text-muted-foreground mt-0.5 block text-xs leading-snug">
                        {formatDuration(arrivals.get(next.stop.inspectionId)!.driveSeconds)} from the next stop
                      </span>
                    ) : null}
                  </span>
                </li>
              ) : null}
              {/* Where they are now is already the last card. */}
              {/* No drive to the property they are standing at: its visits are on that card. */}
              {ahead
                .filter(
                  (listing) =>
                    !(hereByGps && lastItem?.type === 'visit' && listing.stop.buildingId === lastItem.placeId),
                )
                .map(stopRow)}
              {jobberOpen.map(jobberRow)}
            </ol>
          )}

          {total ? (
            <p className="text-muted-foreground mt-2 text-[11px] leading-relaxed">
              {route?.originKind === 'STARTED_VISIT' && here
                ? `The drive is measured from ${here.stop.propertyName}, where ${name} is, not from the office. `
                : ''}
              {route?.originKind === 'FINISHED_VISIT' && lastDone
                ? `The drive is measured from ${lastDone.propertyName}, the last visit ${name} finished, not from the office. `
                : ''}
              {reading
                ? 'All four come from the phone’s positions, read the same way as the timesheet. '
                : actualTotals
                  ? 'On site runs from Start to Submit in the app. '
                  : ''}
              {live && projection && projection.arrivals.length
                ? projection.basis === 'MEASURED'
                  ? `Arrivals use ${perVisit} a visit, measured today. `
                  : `Arrivals assume ${perVisit} a visit. `
                : ''}
              {planned && timingNote(route) ? `${timingNote(route)} ` : ''}
              Texas time.
            </p>
          ) : null}
        </div>
      </div>
    </div>
  );
}
