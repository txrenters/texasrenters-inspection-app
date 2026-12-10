'use client';

import { InfoIcon } from 'lucide-react';
import dynamic from 'next/dynamic';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';

import { OFF_ROUTE_M, projectOntoPath } from '@texasrenters/shared';

/**
 * The least time between two requests for a fresh route.
 *
 * Fifteen seconds. A route is drawn from where somebody was when it was asked
 * for, so by the time it arrives they have moved -- a technician driving away
 * from their next stop is off every route the moment it lands, and without
 * this each fix would buy another billed request. Long enough to stop the
 * loop, short enough that the line never sits wrong for a whole poll.
 */
const REROUTE_ASK_EVERY_MS = 15_000;

import {
  DoneBadge,
  GroupDisc,
  LooseDisc,
  OTHER_PROPERTY_RIM,
  OTHER_PROPERTY_YELLOW,
} from '@/components/map-discs';
import { PageHeader } from '@/components/page-header';
import { SECTION_LABEL } from '@/components/panel';
import { UNGROUPED_GREEN } from '@/components/planning/group-file';
import { useFillHeight } from '@/components/planning/use-fill-height';
import { EmptyState } from '@/components/states';
import { toast } from 'sonner';

import { AddVisitPanel } from '@/components/add-visit-panel';
import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { SegmentedControl } from '@/components/ui/segmented';
import { Skeleton } from '@/components/ui/skeleton';
import { usePermissions } from '@/lib/auth';
import { readingToNow, TRAIL_KIND_COLOR } from '@/lib/day-reading';
import { visitsByProperty } from '@/lib/day-visits';
import { formatDay } from '@/lib/format';
import {
  useAdminMutations,
  useMapAssignments,
  usePropertyLocations,
  useRefreshMapDay,
  useTechnicianLiveFixes,
  useTechnicianLocations,
  useTechnicianPhones,
  useTechnicianRoute,
  useTechnicianRoutes,
  useTechnicianTimeline,
  useTechnicianTrails,
} from '@/lib/queries';
import { technicianColors } from '@/lib/technician-colors';
import { PropertyList } from '@/components/property-list';
import { buildRoster, isOnTheDay, TechnicianRoster, type RosterEntry } from '@/components/technician-roster';
import { TechnicianDayPanel } from '@/components/technician-day-panel';
import type { PlacedByApp, ShownStop } from '@/components/technician-map';
import { DatePicker } from '@/components/ui/date-picker';
import { businessTimeOfDay, businessToday } from '@/lib/clock';
import { motionOf, type Motion } from '@/lib/technician-motion';
import {
  countStatuses,
  firstName,
  hasFreshPosition,
  placeByApp,
  rowStatus,
  statusGroup,
  statusHeadline,
  type RowStatus,
} from '@/lib/technician-status';
import { useMotionTracks } from '@/lib/use-motion-tracks';
import { useNow } from '@/lib/use-now';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import {
  isWithinOfficeHours,
  OFFICE_HOURS_TEXT,
  type AssignedStop,
  type DayStretch,
  type TechnicianMapStatusGroup,
  type TechnicianPosition,
  type TechnicianRoute,
} from '@texasrenters/shared';

/** Stable empties, so a page with nothing loaded does not rebuild what hangs off them every render. */
const NO_POSITIONS: readonly TechnicianPosition[] = [];

/**
 * `ssr: false` is not optional, and stayed so when the map moved to Google.
 *
 * The Maps JavaScript API injects a script tag and measures its container, so
 * a server render produces nothing and throws on the way. Leaflet failed the
 * same way for the same reason, which is why this guard predates the change and
 * outlives it. `dynamic` may only disable SSR from a client component, which is
 * why this page is one.
 */
const TechnicianMap = dynamic(
  () => import('@/components/technician-map').then((module) => module.TechnicianMap),
  {
    ssr: false,
    loading: () => <Skeleton className="h-full w-full rounded-lg" />,
  },
);

/** The technician badge, small enough to sit in a line of text. */
function TechnicianSwatch({ stale = false }: { stale?: boolean }) {
  return (
    <svg aria-hidden="true" height="14" viewBox="0 0 28 28" width="14">
      <circle
        className={stale ? 'fill-map-technician-stale' : 'fill-map-technician'}
        cx="14"
        cy="14"
        r="11"
        stroke="#fff"
        strokeWidth="2.5"
      />
      <circle cx="14" cy="11.1" fill="#fff" r="2.9" />
      <path d="M8.1 20.4c0-3.2 2.7-5.2 5.9-5.2s5.9 2 5.9 5.2z" fill="#fff" />
    </svg>
  );
}

/** A position a few minutes behind: the badge, hollow, as the row's dot is. */
function BehindSwatch() {
  return (
    <svg aria-hidden="true" height="14" viewBox="0 0 28 28" width="14">
      <circle className="stroke-map-technician" cx="14" cy="14" fill="#fff" r="10" strokeWidth="4" />
      <path className="stroke-map-technician" d="M14 9v5.5l3.5 2" fill="none" strokeLinecap="round" strokeWidth="2.5" />
    </svg>
  );
}

/** Where somebody is by the visit they started, not by GPS: the dashed ring. */
function ByAppSwatch() {
  return (
    <svg aria-hidden="true" height="14" viewBox="0 0 28 28" width="14">
      <circle className="stroke-warning" cx="14" cy="14" fill="#fff" r="10.5" strokeDasharray="4 3" strokeWidth="3" />
      <circle className="fill-warning" cx="14" cy="14" r="4" />
    </svg>
  );
}

/** The driving arrow, at the same scale. */
function DrivingSwatch() {
  return (
    <svg aria-hidden="true" height="14" viewBox="0 0 28 28" width="14">
      <circle cx="14" cy="14" fill="#fff" r="12.5" />
      <path className="fill-map-technician" d="M14 3.5 L21 23 L14 18.8 L7 23 Z" />
    </svg>
  );
}

/** The property discs, at a legend's scale: the map's own markers, not stand-ins for them. */
function DiscSwatch({ kind }: { kind: 'GROUP' | 'LOOSE' | 'OTHER' }) {
  return (
    <span aria-hidden="true" className="inline-flex size-4 items-center justify-center [&>svg]:size-4">
      {kind === 'GROUP' ? (
        <GroupDisc fill="#7c3aed" ink="#fff" />
      ) : kind === 'LOOSE' ? (
        <LooseDisc color={UNGROUPED_GREEN} />
      ) : (
        <LooseDisc color={OTHER_PROPERTY_YELLOW} rim={OTHER_PROPERTY_RIM} />
      )}
    </span>
  );
}

/** The tick a disc wears once its inspections are in. */
function DoneSwatch() {
  return (
    <span aria-hidden="true" className="inline-flex size-4 items-center justify-center">
      <DoneBadge />
    </span>
  );
}

/** A technician's line: solid where they went, dashed where they are still to go. */
function LineSwatch({ dashed = false }: { dashed?: boolean }) {
  return (
    <svg aria-hidden="true" className="text-foreground" height="8" viewBox="0 0 20 8" width="20">
      <path
        d="M1 4h18"
        stroke="currentColor"
        strokeDasharray={dashed ? '4 3' : undefined}
        strokeLinecap={dashed ? 'butt' : 'round'}
        strokeWidth={dashed ? 2 : 3}
      />
    </svg>
  );
}

/**
 * A piece of the selected technician's trail in the colour of its kind of time
 * (2026-12-10): solid for on site, driving and a stop, dotted for a silent
 * phone, dashed for before the first job. The colours are the map's own, the
 * same in light and dark.
 */
function KindSwatch({ color, pattern = 'solid' }: { color: string; pattern?: 'solid' | 'dotted' | 'dashed' }) {
  return (
    <svg aria-hidden="true" height="8" viewBox="0 0 20 8" width="20">
      <path
        d="M2 4h16"
        stroke={color}
        strokeDasharray={pattern === 'dotted' ? '0.1 4' : pattern === 'dashed' ? '4 3' : undefined}
        strokeLinecap={pattern === 'dashed' ? 'butt' : 'round'}
        strokeWidth={3}
      />
    </svg>
  );
}

/**
 * One key of the legend: a short label on the line, the full sentence in its
 * tooltip (console-development). Nine sentence-long keys wrapped to three
 * lines under the map and read like a paragraph; the swatches carry the
 * meaning, the words only name it.
 */
function LegendKey({
  children,
  swatch,
  full,
}: {
  children: ReactNode;
  swatch: ReactNode;
  full: string;
}) {
  return (
    <span className="text-muted-foreground flex items-center gap-1.5 whitespace-nowrap" title={full}>
      {swatch}
      {children}
    </span>
  );
}

/** One entry of the legend, read by the short row under the map and by the Legend popover alike. */
interface LegendEntry {
  key: string;
  swatch: ReactNode;
  /** The word on the short row. */
  short: string;
  /** What it means, in full: the row's tooltip and the popover's line. */
  full: string;
  count?: number;
}

/**
 * The legend's meanings, a click away from the map itself (console-development).
 * They were only in hover tooltips on a row under a map 70% of the window tall
 * -- below the fold, and out of reach of a touch screen, which has no hover.
 */
function LegendPopover({ entries }: { entries: readonly LegendEntry[] }) {
  return (
    <Popover>
      <PopoverTrigger asChild>
        {/* The same button as Basemap beside it, so the row reads as one set. */}
        <Button size="sm" variant="secondary">
          <InfoIcon aria-hidden />
          Legend
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-80 max-w-[calc(100vw-2rem)] text-sm">
        <p className={`${SECTION_LABEL} mb-2`}>What the map shows</p>
        <ul className="grid gap-2">
          {entries.map((entry) => (
            <li className="flex items-start gap-2" key={entry.key}>
              <span className="mt-0.5 flex w-5 shrink-0 justify-center">{entry.swatch}</span>
              <span className="min-w-0">
                {entry.full}
                {entry.count !== undefined ? (
                  <span className="text-muted-foreground ml-1.5 font-mono text-xs tabular-nums">
                    {entry.count.toLocaleString()}
                  </span>
                ) : null}
              </span>
            </li>
          ))}
        </ul>
      </PopoverContent>
    </Popover>
  );
}

/**
 * What the map is drawing of the portfolio, said on the map: everybody's, or
 * only the picked technician's day, with the one press that brings the rest
 * back. Beside the Legend, in the map's own row of controls.
 */
function PropertiesShown({
  mine,
  name,
  onShowAll,
  showAll,
  total,
}: {
  /** How many properties are on the picked technician's day. */
  mine: number;
  /** The picked technician's first name, or null when nobody is picked. */
  name: string | null;
  onShowAll: (showAll: boolean) => void;
  showAll: boolean;
  total: number;
}) {
  if (!total) return null;
  const chip =
    'bg-secondary text-secondary-foreground inline-flex h-8 items-center rounded-md px-3 text-xs font-medium whitespace-nowrap shadow-xs';
  if (!name)
    return (
      <span className={chip}>Everyone · all {total.toLocaleString()} properties</span>
    );
  return (
    <span className="inline-flex items-center gap-1.5">
      <span className={chip}>
        {showAll
          ? `All ${total.toLocaleString()} properties`
          : `Only ${name}’s day · ${mine} ${mine === 1 ? 'property' : 'properties'}`}
      </span>
      <Button onClick={() => onShowAll(!showAll)} size="sm" type="button" variant="secondary">
        {showAll ? `Only ${name}’s day` : `Show all ${total.toLocaleString()}`}
      </Button>
    </span>
  );
}

export default function TechnicianMapPage() {
  // `technicians:locate` rather than `technicians:read`: where a named person was
  // at a given minute is a fact about them, not about an inspection, and the
  // two should not open with the same key.
  const permissions = usePermissions();
  const canView = permissions.has('technicians:locate');
  const positions = useTechnicianLocations(canView);
  // Every fix since each trail was fetched, so the live end of the line
  // follows the road rather than running straight to the marker.
  const liveFixes = useTechnicianLiveFixes(canView);
  // Each technician's phone, for the people whose phone has sent no position:
  // their app being open, and why it gives none (2026-12-08).
  const phones = useTechnicianPhones(canView);

  // Properties are a separate grant, and someone may hold one without the
  // other. Asked for only when it is held, so the console never fires a request
  // it knows will be refused.
  const properties = usePropertyLocations(canView && permissions.has('properties:read'));

  // The map fills the window below where it starts, as the Group maker's does,
  // with room left under it for the legend.
  const fill = useFillHeight<HTMLDivElement>({ bottom: 40 });

  /** How many of each disc the legend explains; null where the package is not ours to say. */
  const discCounts = useMemo(() => {
    const list = properties.data ?? [];
    if (!list.some((property) => property.tbpEnrolled !== undefined)) return null;
    return {
      group: list.filter((property) => property.tbpGroup).length,
      loose: list.filter((property) => !property.tbpGroup && property.tbpEnrolled).length,
      other: list.filter((property) => property.tbpEnrolled === false).length,
    };
  }, [properties.data]);

  // Today in Texas, not today where the reader is. The schema stores a date
  // with no clock value, so there is no narrower window to ask for.
  //
  // This used to read the browser's own calendar day, which is right only if
  // the reader shares the field's. The office is often in Manila, thirteen or
  // fourteen hours ahead, so the map opened in the evening there showed *the
  // next day's* assignments — a roster for work nobody had started, and an
  // empty map for the technicians who were actually out.
  const today = useMemo(() => businessToday(), []);
  const [date, setDate] = useState(today);
  // Every minute on today, so a visit somebody has just started shows; a day
  // that is over or not begun changes only when the office moves work.
  const assignments = useMapAssignments(date, canView, date === today ? 60_000 : 5 * 60_000);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  /** Every property back on the map while one technician's day is open. See `onlyDay`. */
  const [showAll, setShowAll] = useState(false);
  /** The map is following the picked technician now, as the map itself reports it. */
  const [following, setFollowing] = useState(false);
  /** Which of the panel's two lists is open, kept while a technician's day takes its place. */
  const [tab, setTab] = useState('technicians');

  /**
   * Opened from a stop on the timesheet (`?technician=…&date=…`): that
   * technician's day, with them picked, so the stop is on the trail in front
   * of the reader. Read once, from the address the page opened at; a day after
   * today has no trail and is ignored.
   */
  useEffect(() => {
    const query = new URLSearchParams(window.location.search);
    const asked = query.get('date');
    if (asked && /^\d{4}-\d{2}-\d{2}$/.test(asked) && asked <= today) setDate(asked);
    const technician = query.get('technician');
    if (technician) setSelectedId(technician);
  }, [today]);

  // One focus at a time. Both selections fly the map somewhere, so holding both
  // would leave two effects fighting over the view -- and "selected" would mean
  // two different things in one panel.
  const [selectedPropertyId, setSelectedPropertyId] = useState<string | null>(null);

  // Both wrapped, because `PropertyList` is memoised and a handler rebuilt on
  // every render defeats that entirely -- and this page re-renders whenever a
  // position arrives over the socket, which is every few seconds. With the list
  // now able to grow to every property, re-rendering all of them on that
  // cadence is a cost with no reader.
  /**
   * Whose day the "Add visit" panel is adding to, while it is open in place of
   * the technician list (the office, 2026-10-02: nested under the last stop it
   * overflowed the sidebar). Null when the list is showing.
   */
  const [addingFor, setAddingFor] = useState<RosterEntry | null>(null);

  const selectTechnician = useCallback((technicianId: string | null) => {
    setSelectedId(technicianId);
    // Each technician's day opens on that day alone.
    setShowAll(false);
    // Cleared whichever way the selection went. Deselecting used to leave a
    // focused stop behind, pointing at a property whose list had just
    // collapsed.
    setSelectedPropertyId(null);
    // A panel adding to somebody no longer selected would add to the wrong day.
    setAddingFor((current) => (current?.technicianId === technicianId ? current : null));
  }, []);

  /**
   * Back to the selected technician, and following them again, from wherever
   * the map has gone (the office, 2026-10-02: "add a button saying see Moses
   * location" -- once a stop was picked, their name only collapsed the list).
   * The count is a request the map acts on each time it goes up, so a second
   * press after panning away still brings them back.
   */
  const [followRequest, setFollowRequest] = useState(0);
  const focusTechnician = useCallback((technicianId: string) => {
    setSelectedId(technicianId);
    setSelectedPropertyId(null);
    setFollowRequest((count) => count + 1);
  }, []);

  const selectProperty = useCallback((propertyId: string | null) => {
    setSelectedPropertyId(propertyId);
    if (propertyId) setSelectedId(null);
  }, []);

  /**
   * A stop inside the selected technician's day.
   *
   * Deliberately *not* `selectProperty`, which clears the technician — that
   * would collapse the very list the stop was clicked in. The technician stays
   * selected, so their round stays highlighted and their route stays drawn
   * while the map moves to one address on it.
   *
   * Safe because the two focus effects key on different things: `FocusSelected`
   * depends on the technician id alone, so it does not re-run when only the
   * property changes. Their flight already happened when the name was clicked.
   * Nothing fights the map for the view.
   */
  const selectStop = useCallback((buildingId: string | null) => {
    setSelectedPropertyId(buildingId);
  }, []);

  // Only for the selected technician. Planning a route calls OSRM once per
  // person, so doing it for the whole roster to draw one line would be paying
  // for five answers to use one.
  const route = useTechnicianRoute(selectedId ?? '', date, Boolean(selectedId));

  /**
   * Ask for a new route the moment they leave the drawn one.
   *
   * The server already redraws when somebody is more than `OFF_ROUTE_M` from
   * the line -- that decision is `needsReroute`, and it is the same constant
   * used here so the two cannot disagree about what "off it" means. What it
   * cannot do is decide when to be asked: the route is polled every thirty
   * seconds, which at motorway speed is the better part of a kilometre driven
   * against a line that already stopped applying. The office watched exactly
   * that (2026-09-22): "moses is not following the route so it should
   * recalculate and reroute the lines also just like google maps".
   *
   * Positions arrive over the socket every few seconds, so this notices within
   * one fix. It refetches rather than computing anything: the route is
   * Google's answer, and the console's job is only to stop waiting for the
   * poll.
   *
   * Throttled to `REROUTE_ASK_EVERY_MS`, which is the guard that matters. A
   * fresh route is drawn from where they were when it was asked for, so by the
   * time it arrives they have moved again -- without this, a technician
   * driving away from their next stop would ask for a new route on every
   * single fix, and every one of those is a billed request.
   */
  const askedForRerouteAt = useRef(0);
  const drawnRoute = route.data?.geometry;
  useEffect(() => {
    if (!selectedId || !drawnRoute || drawnRoute.length < 2) return;
    const here = positions.data?.find((position) => position.technicianId === selectedId);
    if (!here) return;
    const projected = projectOntoPath(here, drawnRoute);
    if (!projected || projected.offsetMeters <= OFF_ROUTE_M) return;
    const now = Date.now();
    if (now - askedForRerouteAt.current < REROUTE_ASK_EVERY_MS) return;
    askedForRerouteAt.current = now;
    void route.refetch();
  }, [drawnRoute, positions.data, route, selectedId]);

  /**
   * Only for the selected technician, and only for the day being looked at.
   *
   * Segmenting a trail is cheap but it is one query per person, and the roster
   * is a list somebody scans rather than reads -- fetching a day for everyone
   * on it would spend a dozen requests to fill in numbers nobody asked for yet.
   */
  const timeline = useTechnicianTimeline(selectedId ?? '', date, Boolean(selectedId));

  /**
   * Which technicians to show: everybody, those sharing a location, those with
   * the app open and no location, or those who are offline.
   *
   * Page level rather than inside the Technicians tab, because it moves the
   * markers on the map as well as the rows in the list. A control tucked into
   * one tab would carry on filtering the map while somebody was looking at the
   * Properties tab and could not see it.
   */
  const [shown, setShown] = useState<TechnicianMapStatusGroup | 'ALL'>('ALL');

  const roster = useMemo(
    () => buildRoster(positions.data ?? [], assignments.data ?? [], phones.data ?? []),
    [positions.data, assignments.data, phones.data],
  );

  /**
   * The people with work on this day -- see `isOnTheDay`. Everything below
   * derives from this one set, so the counts on the filter, the rows in the
   * list and the markers on the map cannot disagree about who is there.
   */
  const dayRoster = useMemo(() => roster.filter(isOnTheDay), [roster]);

  /** The day the page shows is the one happening, so the live positions belong to it. */
  const live = date === today;

  /**
   * One clock and one status each, for the whole page (2026-12-09).
   *
   * The header, the filter, the rows, the pins and the panel under the map
   * each used to decide for themselves whether a technician was "online", from
   * their own reading of the clock and their own rule: the filter counted an
   * open app, the pins did not, and the page said "Online 1" over a map with
   * nobody on it. Now every one of them is handed `statuses`, worked out here
   * from `rowStatus` at one instant.
   *
   * Every five seconds while the day is today, so "8 s ago" and "12 min
   * behind" stay true with nobody touching the page; a day that is over has
   * nothing ticking on it.
   */
  const now = useNow(live ? 5_000 : 60_000);
  const tracks = useMotionTracks(positions.data ?? NO_POSITIONS);
  const motions = useMemo(() => {
    const byTechnician = new Map<string, Motion | null>();
    for (const entry of roster)
      byTechnician.set(entry.technicianId, motionOf(tracks.get(entry.technicianId) ?? [], now));
    return byTechnician;
  }, [now, roster, tracks]);
  const statuses = useMemo(() => {
    const byTechnician = new Map<string, RowStatus>();
    for (const entry of roster)
      byTechnician.set(entry.technicianId, rowStatus(entry, motions.get(entry.technicianId), now));
    return byTechnician;
  }, [motions, now, roster]);

  /**
   * The counts, computed before filtering.
   *
   * On the labels because "who is out right now" is the question the page is
   * usually opened to answer, and a number answers it without anyone having to
   * click the filter to find out it is empty.
   */
  const counts = useMemo(
    () => countStatuses(dayRoster.map((entry) => statuses.get(entry.technicianId) ?? 'OFFLINE')),
    [dayRoster, statuses],
  );

  /**
   * Nobody with work today has the app open, in hours when a phone would be
   * sharing (2026-12-08).
   *
   * Said out loud because "Offline 5" read as five faults. On Monday
   * 2026-12-07 every visit was a work order done in Jobber; nobody opened
   * this app, so no phone started sharing, and the map had no way to say that
   * this is what a quiet day looks like. Only for today, and only once the
   * phones have loaded: a past day's roster says nothing about who is out now.
   */
  const nobodyHasTheAppOpen =
    phones.data !== undefined &&
    live &&
    counts.all > 0 &&
    counts.live === 0 &&
    counts.appOpen === 0 &&
    isWithinOfficeHours(now);

  const visibleRoster = useMemo(
    () =>
      shown === 'ALL'
        ? dayRoster
        : dayRoster.filter(
            (entry) => statusGroup(statuses.get(entry.technicianId) ?? 'OFFLINE') === shown,
          ),
    [dayRoster, shown, statuses],
  );

  /** The technician whose day is open, on the day or not: a link from the timesheet may name anybody. */
  const picked = useMemo(
    () => (selectedId ? (roster.find((entry) => entry.technicianId === selectedId) ?? null) : null),
    [roster, selectedId],
  );
  const pickedStatus = picked ? (statuses.get(picked.technicianId) ?? 'OFFLINE') : null;

  /**
   * The picked technician's day, with the stay at the property they are still
   * at counted as far as the visit's card counts it (`readingToNow`), so the
   * panel's figures and the number on the map say what the card and the box
   * on the map say. Both come from the one response, and change with it.
   */
  const pickedTimeline = useMemo(() => {
    if (!timeline.data) return null;
    const reading = readingToNow(timeline.data.reading ?? null, timeline.data.projection?.current);
    return reading === (timeline.data.reading ?? null) ? timeline.data : { ...timeline.data, reading };
  }, [timeline.data]);

  /**
   * Only the picked technician's day on the map (the office, 2026-12-08: "it
   * should only show the technicians scheduled property on the map and hide
   * other property that is not on that days group schedule").
   *
   * Everything else used to recede to a grey that five hundred discs of it
   * still buried a day of nine under. Hidden now, with one press to bring the
   * rest back for somebody weighing what is nearby.
   */
  const onlyDay = Boolean(selectedId) && !showAll;

  // Null when nobody is selected, which the map reads as "show everything at
  // full strength". An empty set is different and means the selected person
  // has no mapped stops -- worth seeing rather than silently drawing as though
  // nothing were selected.
  const highlighted = useMemo(() => {
    if (!selectedId) return null;
    const match = assignments.data?.find((entry) => entry.technicianId === selectedId);
    // Stops with no building are dropped here and only here: they cannot be
    // highlighted on a map. The panel still lists them, and says why.
    // With what Jobber has them on besides (2026-12-03), so the map shows
    // every place they are sent, not only the inspections.
    return new Set(
      [...(match?.stops ?? []), ...(match?.jobberOnly ?? [])]
        .map((stop) => stop.buildingId)
        .filter((buildingId): buildingId is string => Boolean(buildingId)),
    );
  }, [assignments.data, selectedId]);

  /**
   * A colour each, for the lines and the ring on each marker.
   *
   * Keyed on who is on the day rather than on the roster itself, which is
   * rebuilt from every position the socket delivers: a new map of colours each
   * time would redraw every line on the map every few seconds.
   */
  const dayKey = dayRoster
    .map((entry) => entry.technicianId)
    .sort()
    .join('|');
  const colors = useMemo(() => technicianColors(dayKey ? dayKey.split('|') : []), [dayKey]);

  /**
   * Who is drawn: the people the filter shows, or the picked technician alone
   * while the map is on their day. In a stable form, for the lines' requests
   * and so the markers are not rebuilt on every tick of the clock.
   */
  const visibleKey = (
    onlyDay && selectedId
      ? [selectedId]
      : [
          ...visibleRoster.map((entry) => entry.technicianId),
          // Picked from a marker and then filtered out of the list: still drawn.
          ...(selectedId && !visibleRoster.some((entry) => entry.technicianId === selectedId)
            ? [selectedId]
            : []),
        ]
  ).join('|');
  const visibleIds = useMemo(() => (visibleKey ? visibleKey.split('|') : []), [visibleKey]);

  // The markers follow the same rule, so the list and the map never disagree
  // about who is being shown -- and a marker for somebody who is offline with
  // nothing scheduled can no longer pull the map's bounds halfway round the
  // world.
  const visiblePositions = useMemo(() => {
    const drawn = new Set(visibleIds);
    return (positions.data ?? []).filter((row) => drawn.has(row.technicianId));
  }, [positions.data, visibleIds]);

  /**
   * Everybody's lines: where they went (the office, 2026-10-02: "the trailing
   * lines") and their planned drive through the day's properties ("the lines
   * that connects to the scheduled property"). Behind the same
   * `technicians:locate` as the positions, which this page already requires.
   */
  const trails = useTechnicianTrails(visibleIds, date, live, canView);
  // Not the selected technician's: theirs is the followed route above, drawn
  // in orange, and the dashed one would be a second request for a line the map
  // does not draw. And nobody else's while the map is on one technician's
  // day: a line the map does not draw is not asked for.
  const contextIds = useMemo(
    () => visibleIds.filter((technicianId) => technicianId !== selectedId),
    [selectedId, visibleIds],
  );
  const crewRoutes = useTechnicianRoutes(contextIds, date, canView);
  /** The same planned drives by technician, for the rows: which stop is next. */
  const routesByTechnician = useMemo(() => {
    const byTechnician = new Map<string, TechnicianRoute>();
    for (const each of crewRoutes) byTechnician.set(each.technicianId, each);
    return byTechnician;
  }, [crewRoutes]);

  /**
   * Where a technician is by the visit they pressed Start on, for somebody
   * whose phone gives no position worth following (2026-12-09).
   *
   * The one technician "online" on 2026-12-08 had started a visit at a known
   * address twenty minutes earlier, and the map drew nothing for them at all.
   * Only today, only for people being drawn, and only at a property the reader
   * may see.
   */
  const placedByApp = useMemo<PlacedByApp[]>(() => {
    if (!live) return [];
    const drawn = new Set(visibleIds);
    const places = new Map((properties.data ?? []).map((property) => [property.id, property]));
    return dayRoster.flatMap((entry) => {
      if (!drawn.has(entry.technicianId)) return [];
      const status = statuses.get(entry.technicianId);
      if (!status || hasFreshPosition(status)) return [];
      // The visit they started, or the last one they finished when that is
      // newer (2026-12-10): see `placeByApp`.
      const byApp = placeByApp(entry);
      const place = byApp?.stop.buildingId ? places.get(byApp.stop.buildingId) : undefined;
      if (!byApp || !place) return [];
      return [
        {
          technicianId: entry.technicianId,
          displayName: entry.displayName,
          latitude: place.latitude,
          longitude: place.longitude,
          propertyName: byApp.stop.propertyName,
          kind: byApp.kind,
          at: byApp.at,
        },
      ];
    });
  }, [dayRoster, live, properties.data, statuses, visibleIds]);

  /**
   * Who is out and has no mark on the map, and why, so a name in the list
   * with nothing to find on the map is explained where the reader is looking.
   */
  const notOnTheMap = useMemo(() => {
    if (!live || selectedId) return [];
    const placed = new Map(placedByApp.map((each) => [each.technicianId, each]));
    return visibleRoster.flatMap((entry) => {
      const status = statuses.get(entry.technicianId);
      const byApp = placed.get(entry.technicianId);
      if (byApp)
        return [
          byApp.kind === 'STARTED'
            ? `${entry.displayName} is placed by the visit they started. Their phone gives no location.`
            : `${entry.displayName} is placed by the last visit they finished, at ${businessTimeOfDay(byApp.at)}. No position from their phone since.`,
        ];
      if (entry.position) return [];
      return [
        status === 'NEVER_SIGNED_IN'
          ? `${entry.displayName}: never signed in to the app.`
          : `${entry.displayName}: no position from their phone.`,
      ];
    });
  }, [live, placedByApp, selectedId, statuses, visibleRoster]);

  /** The day's inspections by property: the ticks on the discs, and the links in their windows. */
  const visits = useMemo(() => visitsByProperty(assignments.data), [assignments.data]);

  /**
   * Changing a technician's day from the map (the office, 2026-10-02): the "x"
   * on a visit, and "+ Add visit". The same Assign and Unassign the inspection
   * page uses -- its permission, its audit entry, its push to Jobber -- so the
   * map is a shortcut to them and not a second set of rules.
   */
  const canAssign = permissions.has('inspections:assign');
  const canPlaceProperties = permissions.has('properties:manage');
  const canCreate = permissions.has('inspections:manage');
  const mutations = useAdminMutations();
  const refreshMapDay = useRefreshMapDay();
  /** What the "+ Add visit" panel is showing, for the map to light up. */
  const [searchMatches, setSearchMatches] = useState<string[] | null>(null);
  const searched = useMemo(() => (searchMatches ? new Set(searchMatches) : null), [searchMatches]);
  // The day as it is stored, a Texas day, through the console's own formatter
  // rather than the reader's calendar (console-development).
  const dateLabel = formatDay(date);
  /** How a sentence names the day: the roster's empty line said "today" for any date. */
  const dayPhrase = date === today ? 'today' : `on ${dateLabel}`;

  /** A stop picked in the day's list: its window opens on the map. */
  const [shownStop, setShownStop] = useState<ShownStop | null>(null);
  const showStop = useCallback((stretch: DayStretch) => {
    const stop = stretch.stop;
    if (!stop?.id) return;
    setShownStop((current) => ({
      id: stop.id!,
      latitude: stop.latitude,
      longitude: stop.longitude,
      request: (current?.request ?? 0) + 1,
    }));
  }, []);

  const { locatePropertyFromStop } = mutations;
  const locateFromStop = useCallback(
    async (stop: AssignedStop, segmentId: string) => {
      if (!stop.buildingId) return;
      try {
        await locatePropertyFromStop.mutateAsync({ propertyId: stop.buildingId, segmentId });
        toast.success(`${stop.propertyName} now has a location`);
      } catch (error) {
        toast.error(error instanceof Error ? error.message : 'The location was not saved.');
      }
    },
    [locatePropertyFromStop],
  );

  const removeStop = useCallback(
    async (stop: AssignedStop, technician: RosterEntry, reason: string) => {
      await mutations.unassign.mutateAsync({ id: stop.inspectionId, reason });
      refreshMapDay(date, technician.technicianId);
      toast.success(`${stop.propertyName} is off ${technician.displayName}'s day`, {
        description: 'It stays booked for the day with nobody on it.',
      });
    },
    [date, mutations.unassign, refreshMapDay],
  );

  const assignToDay = useCallback(
    async (technician: RosterEntry, inspectionId: string) => {
      await mutations.assign.mutateAsync({
        id: inspectionId,
        technicianId: technician.technicianId,
        reason: 'Added to the day on the technician map',
        idempotencyKey: crypto.randomUUID(),
      });
      refreshMapDay(date, technician.technicianId);
      toast.success(`Added to ${technician.displayName}'s day`);
    },
    [date, mutations.assign, refreshMapDay],
  );

  // The swatches repeat the markers' own shapes rather than reducing them all
  // to dots. A legend whose keys look nothing like the thing they explain makes
  // the reader do the translation twice. In the row's own words for each
  // status, so the list and the map are read with one vocabulary.
  const legend: LegendEntry[] = [
    {
      key: 'driving',
      swatch: <DrivingSwatch />,
      short: 'Live, driving',
      full: 'Live and driving: a position in the last 3 minutes, pointing the way they are going',
    },
    {
      key: 'live',
      swatch: <TechnicianSwatch />,
      short: 'Live, not driving',
      full: 'Live and not driving: a position in the last 3 minutes',
    },
    {
      key: 'behind',
      swatch: <BehindSwatch />,
      short: '3 to 30 min behind',
      full: 'Live, 3 to 30 minutes behind: where they were then, with no speed or heading',
    },
    {
      key: 'by-app',
      swatch: <ByAppSwatch />,
      short: 'By the app, no GPS',
      full: 'Placed by the visit they started, or the last one they finished: no position from the phone since',
    },
    {
      key: 'stale',
      swatch: <TechnicianSwatch stale />,
      short: 'Last seen 30 min+',
      full: 'Last seen 30 minutes or more ago: faded, and never followed',
    },
    ...(discCounts
      ? [
          {
            key: 'group',
            swatch: <DiscSwatch kind="GROUP" />,
            short: 'TBP group',
            full: "TBP property, in its group's colour",
            count: discCounts.group,
          },
          {
            key: 'loose',
            swatch: <DiscSwatch kind="LOOSE" />,
            short: 'TBP, no group',
            full: 'TBP property in no group',
            count: discCounts.loose,
          },
          {
            key: 'other',
            swatch: <DiscSwatch kind="OTHER" />,
            short: 'Not TBP',
            full: 'Property not on TBP',
            count: discCounts.other,
          },
        ]
      : [
          {
            key: 'property',
            swatch: <DiscSwatch kind="OTHER" />,
            short: 'Property',
            full: 'Property',
            count: properties.data?.length || undefined,
          },
        ]),
    { key: 'done', swatch: <DoneSwatch />, short: 'Submitted', full: 'Inspection submitted that day' },
    // The picked technician's trail is drawn in the four kinds of time instead
    // of their colour, and the legend says which is which.
    ...(selectedId && timeline.data?.reading
      ? [
          { key: 'kind-onsite', swatch: <KindSwatch color={TRAIL_KIND_COLOR.ONSITE} />, short: 'On site', full: 'On site: inside the circle of one of the day’s properties' },
          { key: 'kind-driving', swatch: <KindSwatch color={TRAIL_KIND_COLOR.DRIVING} />, short: 'Driving', full: 'Driving: moving between places, with positions arriving' },
          { key: 'kind-stop', swatch: <KindSwatch color={TRAIL_KIND_COLOR.STOP} />, short: 'Stop', full: 'Stop: five minutes or more standing still somewhere that is not one of the day’s properties' },
          {
            key: 'kind-general',
            swatch: <KindSwatch color={TRAIL_KIND_COLOR.GENERAL} pattern="dotted" />,
            short: 'Phone silent',
            full: 'General time: the phone sent nothing for over five minutes, drawn straight across',
          },
          {
            key: 'kind-outside',
            swatch: <KindSwatch color={TRAIL_KIND_COLOR.OUTSIDE} pattern="dashed" />,
            short: 'Not counted',
            full: 'Before the first job, and after the last on a day that is over: not in the hours, as on the timesheet',
          },
        ]
      : [{ key: 'driven', swatch: <LineSwatch />, short: 'Driven', full: 'Where they drove, in their colour' }]),
    {
      key: 'ahead',
      swatch: <LineSwatch dashed />,
      short: 'Route ahead',
      full: "Route on to the day's properties",
    },
  ];

  return (
    <>
      <PageHeader
        // The day, the time it is in Texas, and who can be seen -- in the same
        // three numbers as the filter under it. "Most recent report 4 days ago"
        // said none of it.
        description={
          !canView
            ? 'Where each technician is, while their app is open.'
            : live
              ? `${formatDay(date, 'long')} · ${businessTimeOfDay(new Date(now).toISOString())} in Texas · ${statusHeadline(counts)}`
              : `${formatDay(date, 'long')} · ${counts.all} ${counts.all === 1 ? 'technician' : 'technicians'} had work that day. Where each phone is now is on today’s map.`
        }
        title="Technician map"
      />

      {!canView ? (
        <EmptyState
          description="Ask an administrator for the technicians permission if you need it."
          title="You do not have access to technician locations"
        />
      ) : (
        /* The map is the page, and it renders whether or not anybody has
           reported. An empty map still says where the work is — the city, the
           streets, the shape of the patch — and replacing it with a card meant
           the most ordinary state of all, nobody on shift, showed nothing at
           all. Anything worth saying is said over the top of it instead. */
        <div className="space-y-2">
          {/* The roster sits beside the map on a wide screen and above it on a
              narrow one. Above rather than below: on a phone the list is the
              faster answer to "who is out", and a map you have to scroll past
              to reach it is the wrong way round. */}
          {/* 380 pixels, not 280: a row carries a status, a reason in whole
              sentences and a count, and at 280 the one line it had was cut
              off before it said anything ("Phone last seen Fri 5:0..."). */}
          <div className="grid gap-3 lg:grid-cols-[380px_minmax(0,1fr)]">
            <div
              className="bg-card flex h-[70vh] flex-col overflow-hidden rounded-lg border"
              style={fill.height ? { height: fill.height } : undefined}
            >
              {addingFor ? (
                /* The whole sidebar, not a box inside the list: the panel
                   scrolls its own results under a search box that stays put. */
                <div className="flex min-h-0 flex-1 flex-col">
                  <AddVisitPanel
                    canAssign={canAssign}
                    canCreate={canCreate}
                    date={date}
                    dateLabel={dateLabel}
                    onAssign={(inspectionId) => assignToDay(addingFor, inspectionId)}
                    onClose={() => setAddingFor(null)}
                    onFocusProperty={selectStop}
                    onSearchChange={setSearchMatches}
                    properties={properties.data ?? []}
                    technicianId={addingFor.technicianId}
                    technicianName={addingFor.displayName}
                  />
                </div>
              ) : picked && pickedStatus ? (
                /* One technician's day, in place of the list they were picked
                   from: who, how their phone is doing and why, the day's
                   figures, and every visit on one timeline. */
                <TechnicianDayPanel
                  color={colors.get(picked.technicianId) ?? null}
                  dateLabel={dateLabel}
                  entry={picked}
                  following={following}
                  live={live}
                  motion={motions.get(picked.technicianId) ?? null}
                  now={now}
                  onAddVisit={canAssign || canCreate ? setAddingFor : undefined}
                  onBack={() => selectTechnician(null)}
                  onFocusTechnician={focusTechnician}
                  onLocateFromStop={canPlaceProperties ? locateFromStop : undefined}
                  onOpenToday={live ? undefined : () => setDate(today)}
                  onRemoveStop={canAssign ? removeStop : undefined}
                  onSelectStop={selectStop}
                  onShowStop={showStop}
                  route={route.data ?? null}
                  selectedStopBuildingId={selectedPropertyId}
                  status={pickedStatus}
                  timeline={pickedTimeline}
                />
              ) : (
                <>
                  {/*
                    Who the page is about, at the head of the panel and above both
                    of its tabs, because it moves the markers on the map as well as
                    the rows in the list (console-development: it was a second row
                    of tabs that looked exactly like the Technicians / Properties
                    switch below, doing a different job).

                    Counts on the options because "how many are out right now" is
                    the question this page is usually opened for. They count the
                    whole roster, not the filtered view, or the number would change
                    to match whatever was already selected. The same three numbers
                    as the line under the page's title, from the same statuses the
                    rows and the pins are drawn from.
                  */}
                  <div className="shrink-0 border-b px-2 py-2">
                    <SegmentedControl
                      aria-label="Filter technicians by what their phone is sharing"
                      onChange={setShown}
                      options={[
                        { value: 'ALL', label: 'All', count: counts.all },
                        // The marker's own colours, so the filter and the map read alike.
                        { value: 'LIVE', label: 'Live', count: counts.live, dotClassName: 'bg-map-technician' },
                        { value: 'APP_OPEN', label: 'App open', count: counts.appOpen, dotClassName: 'bg-warning' },
                        {
                          value: 'OFFLINE',
                          label: 'Offline',
                          count: counts.offline,
                          dotClassName: 'bg-map-technician-stale',
                        },
                      ]}
                      value={shown}
                    />
                    {nobodyHasTheAppOpen ? (
                      <p
                        className="border-l-warning text-muted-foreground mt-2 border-l-2 py-0.5 pl-2 text-xs"
                        role="status"
                      >
                        <span className="text-foreground font-medium">Nobody has the app open.</span>{' '}
                        A phone shares its location only after its technician opens the inspection app
                        in office hours ({OFFICE_HOURS_TEXT}). Work done only in Jobber does not put
                        them on this map.
                      </p>
                    ) : null}
                  </div>
                  <Tabs className="flex min-h-0 flex-1 flex-col" onValueChange={setTab} value={tab}>
                    <TabsList className="m-2 grid shrink-0 grid-cols-2">
                      <TabsTrigger value="technicians">Technicians</TabsTrigger>
                      <TabsTrigger value="properties">
                        Properties
                        {properties.data?.length ? (
                          <span className="text-muted-foreground ml-1.5 tabular-nums">
                            {properties.data.length}
                          </span>
                        ) : null}
                      </TabsTrigger>
                    </TabsList>

                    <TabsContent className="mt-0 flex min-h-0 flex-1 flex-col" value="technicians">
                      {/* The date sits above the list rather than beside the map,
                          because it governs the list: positions are always live, and
                          only the assignments below answer to it. Putting it over the
                          map would suggest it moved the pins through time. */}
                      <div className="space-y-2 border-b px-3 py-3">
                        <label className={`${SECTION_LABEL} block`} htmlFor="roster-date">
                          Assignments for
                        </label>
                        <DatePicker
                          aria-label="Show assignments for this date"
                          id="roster-date"
                          onChange={(next) => {
                            // Empty means the picker was cleared. A day is required
                            // here, so it falls back to today rather than asking the
                            // API for assignments on no date at all.
                            setDate(next || today);
                            // The selected technician may have no work on the new day,
                            // and a highlight left over from a different date would be
                            // quietly wrong.
                            setSelectedId(null);
                            setAddingFor(null);
                          }}
                          value={date}
                        />
                      </div>
                      <div className="min-h-0 flex-1 overflow-y-auto">
                        <TechnicianRoster
                          colors={colors}
                          dayPhrase={dayPhrase}
                          entries={visibleRoster}
                          motions={motions}
                          now={now}
                          onSelect={selectTechnician}
                          routes={routesByTechnician}
                        />
                      </div>
                    </TabsContent>

                    {/* Selecting one takes the map to it, exactly as the roster
                        does for a technician -- the panel behaves the same way
                        whichever tab is open. */}
                    <TabsContent className="mt-0 min-h-0 flex-1" value="properties">
                      <PropertyList
                        onSelect={selectProperty}
                        properties={properties.data ?? []}
                        selectedId={selectedPropertyId}
                      />
                    </TabsContent>
                  </Tabs>
                </>
              )}
            </div>

            {/* `isolate` is load-bearing, not decoration. Leaflet gives its own
                controls `z-index: 1000` and its panes 400-700, and without a
                stacking context here those values compete with the whole page —
                so the theme menu and every other popover rendered into a portal
                at `z-50` came out *underneath* the map. Isolating confines
                Leaflet's z-indexes to this box, where they still order its own
                layers correctly and stop escaping. */}
            <div
              className="relative isolate h-[70vh] w-full overflow-hidden rounded-lg border"
              ref={fill.ref}
              style={fill.height ? { height: fill.height } : undefined}
            >
              <TechnicianMap
                colors={colors}
                // Beside Basemap, in the map's own row of controls: placed in
                // the same corner on its own, the two were drawn on top of each
                // other.
                controls={
                  <>
                    <LegendPopover entries={legend} />
                    <PropertiesShown
                      mine={highlighted?.size ?? 0}
                      name={picked ? firstName(picked.displayName) : null}
                      onShowAll={setShowAll}
                      showAll={showAll}
                      total={properties.data?.length ?? 0}
                    />
                  </>
                }
                crewRoutes={crewRoutes}
                currentInspectionIds={
                  selectedId ? (timeline.data?.projection.current?.inspectionIds ?? null) : null
                }
                followRequest={followRequest}
                highlightedBuildingIds={highlighted}
                live={live}
                now={now}
                onFocusTechnician={focusTechnician}
                onFollowingChange={setFollowing}
                onSelectTechnician={selectTechnician}
                onlyHighlighted={onlyDay}
                // Where they are now belongs to today, not to a day that is over.
                placedByApp={live ? placedByApp : []}
                liveFixes={live ? liveFixes : null}
                positions={live ? visiblePositions : NO_POSITIONS}
                reading={selectedId ? (pickedTimeline?.reading ?? null) : null}
                shownStop={shownStop}
                projection={selectedId ? (timeline.data?.projection ?? null) : null}
                properties={properties.data ?? []}
                route={selectedId ? (route.data ?? null) : null}
                searchedPropertyIds={searched}
                selected={picked && pickedStatus ? { entry: picked, status: pickedStatus } : null}
                selectedPropertyId={selectedPropertyId}
                selectedTechnicianId={selectedId}
                statuses={statuses}
                tracks={tracks}
                trails={trails}
                visits={visits}
              />

              {/* Who is out with no mark on the map, where the reader is
                  looking for them (2026-12-09): a name in the list with
                  nothing to find on the map was the whole of "the indicator
                  is gone". Clear of Mapbox's logo in the corner under it. */}
              {notOnTheMap.length ? (
                <div className="pointer-events-none absolute bottom-9 left-2.5 z-10 max-w-[min(20rem,calc(100%-9rem))]">
                  <div className="bg-background/95 pointer-events-auto rounded-md border px-3 py-2 text-xs leading-relaxed shadow-sm">
                    <p className={SECTION_LABEL}>Not on the map</p>
                    <ul className="mt-1 space-y-1">
                      {notOnTheMap.map((line) => (
                        <li key={line}>{line}</li>
                      ))}
                    </ul>
                  </div>
                </div>
              ) : null}

              {positions.isError || (!positions.isLoading && !positions.data?.length) ? (
                /* `pointer-events-none` on the wrapper and restored on the
                   notice: a banner that swallowed drags would make the map
                   behind it look broken. z-[1000] because Leaflet's own panes
                   sit at 400-700. Below the Legend button, not across it, and
                   short of the zoom and compass buttons down the right edge,
                   which it ran under on a phone. */
                <div className="pointer-events-none absolute inset-x-0 top-14 z-[1000] flex justify-center px-12">
                  <div className="bg-background/95 pointer-events-auto rounded-md border px-3 py-2 text-sm shadow-sm">
                    {positions.isError ? (
                      <span className="flex items-center gap-2">
                        <span className="text-destructive">Could not load positions.</span>
                        <Button onClick={() => void positions.refetch()} size="sm" type="button" variant="outline">
                          Try again
                        </Button>
                      </span>
                    ) : (
                      <span className="text-muted-foreground">
                        No handset has reported a position yet — they appear once a technician
                        opens the app.
                      </span>
                    )}
                  </div>
                </div>
              ) : null}
            </div>
          </div>

          {/* The short row stays, for a glance; the sentences are in the
              Legend popover on the map and in each key's tooltip. */}
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
            {legend.map((entry) => (
              <LegendKey full={entry.full} key={entry.key} swatch={entry.swatch}>
                {entry.short}
                {entry.count !== undefined ? <span className="font-mono">{entry.count}</span> : null}
              </LegendKey>
            ))}
          </div>
        </div>
      )}
    </>
  );
}
