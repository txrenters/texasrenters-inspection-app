'use client';

import { OFFICE, type JobberDayRow, type PropertyPosition, type TechnicianPhone, type TechnicianPosition } from '@texasrenters/shared';
import { useRouter } from 'next/navigation';
import { memo, useCallback, useEffect, useMemo, useRef } from 'react';
import { CheckIcon, PlusIcon } from 'lucide-react';
import { Layer, Marker, Source, useMap } from 'react-map-gl/mapbox';

import { ConsoleMap } from '@/components/console-map';
import { fitTo } from '@/components/map-camera';
import { VisitPin, type VisitPinKind } from '@/components/map-discs';
import { featureCollection, lineFeature, pointFeature } from '@/components/map-geometry';
import { AccuracyLayer, TechnicianMarker } from '@/components/map-portfolio';
import { visitsByProperty } from '@/lib/day-visits';
import { formatScheduledDate, initials } from '@/lib/format';
import { businessTimeOfDay } from '@/lib/clock';
import { useMapAssignments, usePropertyLocations, useTechnicianLocations, useTechnicianPhones } from '@/lib/queries';
import { dayOfMonth, peopleOf, sortVisits, statusGroup, taskPlaceOf, technicianKey, visitName, weekdayOf } from '@/lib/schedule-calendar';
import { draftClock, useScheduleDraft } from '@/lib/schedule-draft';
import { useHoveredVisit } from '@/lib/schedule-hover';
import { motionOf, type Motion } from '@/lib/technician-motion';
import { firstName, markerNote, rowStatus, type RowStatus } from '@/lib/technician-status';
import { useMotionTracks } from '@/lib/use-motion-tracks';
import { useNow } from '@/lib/use-now';
import { cn } from '@/lib/utils';

import { useHeightToScreenBottom } from './panel-height';

type Point = [number, number];
type Path = Point[];

const NO_LIVE: readonly TechnicianPosition[] = [];
const NO_PHONES: readonly TechnicianPhone[] = [];

/** A position older than this is not where anybody is now, and is not drawn. */
export const NOW_WITHIN_MS = 12 * 60 * 60_000;
/** Up to this old, a position is simply "now"; older, it says the time it is from. */
const NOW_FRESH_MS = 10 * 60_000;

export interface TechnicianNow {
  technicianId: string;
  name: string;
  latitude: number;
  longitude: number;
  /** "now", or the Texas time of a position that is some minutes old: "2:14 PM". */
  when: string;
  /** The position itself, for the marker the Technician map draws from it. */
  position: TechnicianPosition;
}

/**
 * Where each technician is now, for the Schedule's map (the office,
 * 2026-12-21: "just dsiplay the location in schedule map, like the location in
 * technician on where he is now").
 *
 * From the positions the console already holds for the Technician map -- read
 * once a minute and moved as each phone reports, over the socket. Nobody
 * hidden by the Team filter, nobody with no name, and no position from another
 * day: an old one is where they were, not where they are.
 */
export function techniciansNow(
  positions: readonly TechnicianPosition[],
  hidden: ReadonlySet<string>,
  now: number,
): TechnicianNow[] {
  return positions.flatMap((position) => {
    const age = now - new Date(position.recordedAt).getTime();
    if (!position.technician || hidden.has(technicianKey(position.technicianId))) return [];
    if (!Number.isFinite(age) || age > NOW_WITHIN_MS) return [];
    return [
      {
        technicianId: position.technicianId,
        name: position.technician.displayName,
        latitude: position.latitude,
        longitude: position.longitude,
        when: age <= NOW_FRESH_MS ? 'now' : (businessTimeOfDay(position.recordedAt) ?? 'earlier'),
        position,
      },
    ];
  });
}

/** One person as the map draws them: the Technician map's marker, and the words beside it. */
export interface NowMarked {
  person: TechnicianNow;
  status: RowStatus;
  motion: Motion | null;
  /** "Ada · 42 km/h", "Ada · on foot", "Ada · not moving", "Ada · last seen 2:15 PM". */
  label: string;
}

/**
 * How each of them is drawn: as on the Technician map (the office, 2026-12-29:
 * "the same as technician map like that walking logic"). The one rule that map
 * reads everywhere (`rowStatus`) and its own words (`markerNote`): the arrow
 * while they drive, the person while they stand or walk, faded once the
 * position is thirty minutes old.
 */
export function nowMarks(
  people: readonly TechnicianNow[],
  phones: readonly TechnicianPhone[],
  motions: ReadonlyMap<string, Motion | null>,
  now: number,
): NowMarked[] {
  const phoneOf = new Map(phones.map((phone) => [phone.technicianId, phone]));
  return people.map((person) => {
    const motion = motions.get(person.technicianId) ?? null;
    const status = rowStatus({ position: person.position, phone: phoneOf.get(person.technicianId) ?? null }, motion, now);
    const note = markerNote(status, person.position, motion, now);
    return { person, status, motion, label: note ? `${firstName(person.name)} · ${note}` : firstName(person.name) };
  });
}

/**
 * Jobber's blue: every arrow on its map is this one colour. It was a teal two pixels wide (2026-12-01),
 * which the roads' own orange and the pins lay over (the office, 2026-12-23, with one technician picked:
 * "the route or visit ... cannot be seen on map"); Jobber's is a strong blue.
 *
 * And thin, as Jobber's (the same day, with the wide lines of that morning one over another where two
 * routes crossed: "can we fix the line??? make it the same as jobber"): Jobber draws a fine line with a
 * small open arrowhead half way along each leg and another where it arrives, so two legs over one
 * another -- out to a stop and back -- are still read as two.
 */
export const ARROW_BLUE = '#4338f5';
const ARROW_WIDTH = 1.75;

/**
 * How near the map goes to frame a day. One technician with one stop was framed at the streets round it
 * (2026-12-23): a dot on a street corner, with nothing to say where in the city. Jobber's map stays where
 * the whole area is read.
 */
const DAY_MAX_ZOOM = 11.5;

export interface Run {
  technicianId: string;
  name: string;
  /** The day's stops in order, `[latitude, longitude]`: where the arrows go, and the frame. */
  stops: Path;
}

/**
 * Each technician's day as the map draws it: the visits the calendar shows in
 * their column that have a place, in the calendar's own order -- timed ones by
 * the clock, then Anytime in the order the office dragged them into in Jobber.
 *
 * From the calendar's rows, not from the inspections assigned here. Those are
 * only part of a day: on 2026-11-30 a technician with three visits on the
 * calendar had one inspection and two Jobber work orders, so the map drew one
 * pin's worth of route -- no arrow at all -- and framed that single stop. A
 * visit with two people on it is a stop for each. A cancelled visit, a visit
 * with no place, and anybody the Team filter hides are left out.
 */
export function dayRuns(
  rows: readonly JobberDayRow[],
  positions: ReadonlyMap<string, PropertyPosition>,
  names: ReadonlyMap<string, string> = new Map(),
  hidden: ReadonlySet<string> = new Set(),
): Run[] {
  const stopsOf = new Map<string, Path>();
  for (const row of sortVisits(rows, visitName)) {
    if (statusGroup(row) === 'cancelled') continue;
    // A task at a supply store is a stop of the day too, as on Jobber's map (2026-12-29).
    const place = row.buildingId ? positions.get(row.buildingId) : taskPlaceOf(row);
    if (!place) continue;
    for (const technicianId of peopleOf(row)) {
      if (!technicianId || hidden.has(technicianKey(technicianId))) continue;
      const stops = stopsOf.get(technicianId) ?? [];
      stops.push([place.latitude, place.longitude]);
      stopsOf.set(technicianId, stops);
    }
  }
  return [...stopsOf]
    .map(([technicianId, stops]): Run => ({ technicianId, name: names.get(technicianId) ?? 'Technician', stops }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

const NO_PLACES: readonly string[] = [];

/** Why a card of the day has no pin. */
export type NotOnMapReason = 'NO_PROPERTY' | 'NO_LOCATION';

export const NOT_ON_MAP_WORDS: Record<NotOnMapReason, string> = {
  NO_PROPERTY: 'No single property in this app matches its address: add the address under Properties, or check it is not there twice.',
  NO_LOCATION: 'Its property has no location on the map yet.',
};

/**
 * The day's cards that have no pin, each with why (the office, 2026-12-23, of a Jobber visit missing from
 * the map: "why it happened, are you sure it will not happen again soon?"). A pin needs the card to be at a
 * property this app holds, and that property to have a location; the map said only how many had none, and
 * finding which, and why, took a query of the database. Read from what the map already has.
 */
export function notOnMap(
  rows: readonly JobberDayRow[],
  positions: ReadonlyMap<string, PropertyPosition>,
): { key: string; name: string; reason: NotOnMapReason }[] {
  return rows.flatMap((row) => {
    if (row.buildingId && positions.has(row.buildingId)) return [];
    if (taskPlaceOf(row)) return [];
    return [{ key: row.key, name: visitName(row), reason: row.buildingId ? ('NO_LOCATION' as const) : ('NO_PROPERTY' as const) }];
  });
}

/** The compass bearing from one place to the next, in degrees clockwise from north. */
export function bearing([fromLatitude, fromLongitude]: Point, [toLatitude, toLongitude]: Point): number {
  const radians = (degrees: number) => (degrees * Math.PI) / 180;
  const along = radians(toLongitude - fromLongitude);
  const y = Math.sin(along) * Math.cos(radians(toLatitude));
  const x =
    Math.cos(radians(fromLatitude)) * Math.sin(radians(toLatitude)) -
    Math.sin(radians(fromLatitude)) * Math.cos(radians(toLatitude)) * Math.cos(along);
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

/**
 * Jobber's arrows (the office, 2026-12-01: "make the arrow the same as
 * jobber"): a straight line from each stop to the next in the order of the
 * day, with a head at the stop it arrives at. Two visits at one property in a
 * row are one place, and draw nothing between them.
 */
export function runArrows(runs: readonly Run[]): { from: Point; to: Point; bearing: number }[] {
  return runs.flatMap((run) =>
    run.stops.flatMap((to, index) => {
      const from = run.stops[index - 1];
      if (!from || (from[0] === to[0] && from[1] === to[1])) return [];
      return [{ from, to, bearing: bearing(from, to) }];
    }),
  );
}

/**
 * Where each property on the day stands, as Jobber's pins say it: completed
 * once every visit there is done, nobody assigned while one still to do has no
 * one on it, and to do otherwise. Read from the visits the calendar shows.
 */
export function pinsOf(rows: readonly JobberDayRow[]): Map<string, VisitPinKind> {
  const byProperty = new Map<string, { open: number; unassigned: number }>();
  for (const row of rows) {
    if (!row.buildingId) continue;
    const group = statusGroup(row);
    if (group === 'cancelled') continue;
    const held = byProperty.get(row.buildingId) ?? { open: 0, unassigned: 0 };
    const done = group === 'done' || Boolean(row.jobber?.completed);
    if (!done) {
      held.open += 1;
      if (!peopleOf(row).some(Boolean)) held.unassigned += 1;
    }
    byProperty.set(row.buildingId, held);
  }
  return new Map(
    [...byProperty].map(([id, held]) => [id, held.unassigned ? 'unassigned' : held.open ? 'todo' : 'done'] as const),
  );
}

/** A task pinned at a place of its own: its address is no property here. */
export interface TaskPin {
  id: string;
  latitude: number;
  longitude: number;
  kind: VisitPinKind;
  /** "Pick up Materials · 18251 Gulf Freeway, Webster, Texas 77598". */
  title: string;
}

/**
 * The day's tasks that are at no property here -- one of Jobber's, at a supply store -- each a pin where the
 * sync placed its address (the office, 2026-12-29: "in jobber it shows the address of the home depot ... in
 * inspection not"). Done once ticked, nobody's while nobody is on it. A cancelled one has none.
 */
export function taskPins(rows: readonly JobberDayRow[]): TaskPin[] {
  return rows.flatMap((row) => {
    const place = taskPlaceOf(row);
    if (!place || statusGroup(row) === 'cancelled') return [];
    const kind: VisitPinKind = row.item?.completed ? 'done' : peopleOf(row).some(Boolean) ? 'todo' : 'unassigned';
    return [{ ...place, kind, title: [visitName(row), row.item?.address].filter(Boolean).join(' · ') }];
  });
}

/**
 * Jobber's map beside the schedule: the day's properties alone, as its pins,
 * with a straight teal arrow from each of a technician's stops to the next.
 *
 * Only the day's properties are drawn (the office, 2026-11-05: "hide those
 * other properties or groups if not shown"); the rest of the portfolio is the
 * technician map's and the Group maker's. The lines along the roads, with the
 * drive done and the drive ahead, are the technician map's too: here the office
 * asked for Jobber's arrows instead (2026-12-01).
 *
 * **What it costs, per day shown:** one Mapbox map load while "Map" is on, one
 * read of the day's assignments (every five minutes), and the property
 * positions (cached thirty minutes, shared with every map). No route is read
 * and no Directions or Matrix request is made for this map: an arrow is drawn
 * in the browser from two places it already has.
 */
export function ScheduleMap({
  date,
  rows: dayRows,
  hiddenTechnicians: teamHidden,
  focus = null,
  names,
  only = null,
  unscheduled = NO_PLACES,
}: {
  /**
   * A property the page is pointing to -- a suggestion picked on the AI
   * suggestions card (2026-12-01). It is pinned and ringed whether or not it is
   * on the day shown, and the map moves to it. Its place comes from the
   * positions the map already has: pointing asks no provider anything.
   */
  focus?: {
    buildingId: string | null;
    label: string;
    /** The stop its arrow starts from: the technician's work it would go beside on the day suggested. */
    fromBuildingId?: string | null;
    /** Said after the label: the day suggested, and who. */
    note?: string;
  } | null;
  date: string;
  /**
   * The day's visits as the calendar shows them -- its Team, Type and Status
   * filters applied, Jobber's own work included (2026-11-26: "it also shows the
   * property current in calendar"). The map pins these and nothing else.
   */
  rows: readonly JobberDayRow[];
  /** The calendar's Team filter: a technician hidden there has no arrows. */
  hiddenTechnicians: ReadonlySet<string>;
  /** Who each technician is, as the calendar names its columns. */
  names?: ReadonlyMap<string, string>;
  /**
   * One person picked in the calendar -- a click on their column's name (the
   * office, 2026-12-01: "when i click amy wilson or any technician in calendar,
   * it also only shows amy in map"). Only their stops are pinned and only their
   * arrows drawn, the map is framed on them, and the header says so with the
   * way back. `key` is the column's: a technician's id, or Unassigned's.
   */
  only?: { key: string; name: string; onClear: () => void } | null;
  /**
   * The properties of the cards the Unscheduled panel is showing, while it is
   * open (the office, 2026-12-15, with Jobber's map: "show the unscheduled card
   * as red in map"): each is pinned red, as Jobber pins its Unscheduled. From
   * the positions the map already has -- no provider is asked where anything
   * is, so a card with no property linked here (a "House" card) has no pin. A
   * property with a visit on the day shown keeps the day's pin.
   */
  unscheduled?: readonly string[];
}) {
  const assignments = useMapAssignments(date);
  const locations = usePropertyLocations();
  const live = useTechnicianLocations();
  const onlyKey = only?.key ?? null;
  // A visit two people share is still the picked person's stop.
  const rows = useMemo(
    () => (onlyKey ? dayRows.filter((row) => peopleOf(row).some((id) => technicianKey(id) === onlyKey)) : dayRows),
    [dayRows, onlyKey],
  );
  // With one person picked, everybody else is hidden as the Team filter would hide them.
  const hiddenTechnicians = useMemo(() => {
    if (!onlyKey) return teamHidden;
    const others = new Set<string>([
      ...dayRows.flatMap((row) => peopleOf(row).map(technicianKey)),
      ...(assignments.data ?? []).map((entry) => technicianKey(entry.technicianId)),
    ]);
    others.delete(onlyKey);
    return others;
  }, [assignments.data, dayRows, onlyKey, teamHidden]);
  const shown = useMemo(
    () => (assignments.data ?? []).filter((entry) => !hiddenTechnicians.has(technicianKey(entry.technicianId))),
    [assignments.data, hiddenTechnicians],
  );

  const { dayProperties, highlighted, visits, runs, unplaced, pins, pointed, pointedFrom, positions } = useMemo(() => {
    const positions = new Map<string, PropertyPosition>((locations.data ?? []).map((place) => [place.id, place]));
    const onDay = new Set(rows.flatMap((row) => (row.buildingId ? [row.buildingId] : [])));
    const waiting = new Set(unscheduled.filter((id) => positions.has(id)));
    const pointed = focus?.buildingId ? (positions.get(focus.buildingId) ?? null) : null;
    // Where the suggested arrow starts: only with somewhere to point it.
    const pointedFrom = pointed && focus?.fromBuildingId ? (positions.get(focus.fromBuildingId) ?? null) : null;
    const pins = pinsOf(rows);
    // Pointed to from the card and not on the day shown: work nobody is on yet, so that pin.
    if (pointed && !pins.has(pointed.id)) pins.set(pointed.id, 'unassigned');
    // The stop the arrow starts from, when it is on another day than the one shown: the technician's work, still to do.
    if (pointedFrom && !pins.has(pointedFrom.id)) pins.set(pointedFrom.id, 'todo');
    // On no day yet: Jobber's red pin, unless the property has a visit on the day shown.
    for (const id of waiting) if (!pins.has(id)) pins.set(id, 'unscheduled');
    return {
      dayProperties: (locations.data ?? []).filter(
        (place) => onDay.has(place.id) || waiting.has(place.id) || place.id === pointed?.id || place.id === pointedFrom?.id,
      ),
      // Drawn in full, not dimmed: the day's, and the unscheduled ones the panel shows.
      highlighted: waiting.size ? new Set([...onDay, ...waiting]) : onDay,
      pointed,
      pointedFrom,
      positions,
      // The inspections at each property, for its window. The arrows are not drawn from these.
      visits: visitsByProperty(shown),
      runs: dayRuns(rows, positions, names, hiddenTechnicians),
      pins,
      // On the calendar but with no place to pin: no building, or one not yet placed.
      unplaced: locations.data ? notOnMap(rows, positions) : [],
    };
  }, [focus?.buildingId, focus?.fromBuildingId, hiddenTechnicians, locations.data, names, rows, shown, unscheduled]);
  // Where each person shown is now. Not framed: the map stays on the day's stops.
  // Drawn as the Technician map draws them (2026-12-29): the same two reads of this app's own -- positions and
  // phones, kept by the socket and asked again each minute -- and the same rule. No provider is asked anything.
  const phones = useTechnicianPhones();
  const now = useNow(30_000);
  const tracks = useMotionTracks(live.data ?? NO_LIVE);
  const people = useMemo(() => {
    const shown = techniciansNow(live.data ?? NO_LIVE, hiddenTechnicians, now);
    const motions = new Map(shown.map((person) => [person.technicianId, motionOf(tracks.get(person.technicianId) ?? [], now)] as const));
    return nowMarks(shown, phones.data ?? NO_PHONES, motions, now);
  }, [hiddenTechnicians, live.data, now, phones.data, tracks]);
  const vague = useMemo(() => people.map((mark) => mark.person.position), [people]);
  // A click on one of them opens the Technician map on that person, followed, with their day (the office,
  // 2026-12-29, of that map's panel, lines and Re-center: "when icon is click do this"). That map reads
  // their route; this one still reads none.
  const router = useRouter();
  const openOnTechnicianMap = useCallback((technicianId: string) => router.push(`/map?technician=${encodeURIComponent(technicianId)}`), [router]);
  // The suggested arrow: from the technician's stop it would go beside to the work order's property.
  const suggested = useMemo(
    () =>
      pointed && pointedFrom
        ? { from: [pointedFrom.latitude, pointedFrom.longitude] as Point, to: [pointed.latitude, pointed.longitude] as Point }
        : null,
    [pointed, pointedFrom],
  );
  const ringed = useMemo(() => (pointed ? new Set([pointed.id]) : null), [pointed]);
  // The work being typed into the small window (2026-12-15): where it would be, whatever day is shown.
  const draft = useScheduleDraft();
  // A supply store picked for a task carries its own place: it is no property the map holds.
  const draftPlace = draft ? (positions.get(draft.buildingId) ?? (draft.place ? { id: draft.buildingId, ...draft.place } : null)) : null;
  // Everything pinned is framed, not only what an arrow reaches: a visit nobody is on is on the day too.
  // The draft with them, so the address is seen against the day's routes.
  // The day's tasks at a supply store: pinned and framed with the day's properties.
  const tasks = useMemo(() => taskPins(rows), [rows]);
  const framed = useMemo(
    () => [
      ...dayProperties.map((place): Point => [place.latitude, place.longitude]),
      ...tasks.map((place): Point => [place.latitude, place.longitude]),
      ...(draftPlace ? [[draftPlace.latitude, draftPlace.longitude] as Point] : []),
    ],
    [dayProperties, draftPlace, tasks],
  );
  // As tall as the room under it: its foot was off the bottom of the screen until the page was scrolled.
  // The map is told of each new height as it is set: it redraws to its box only when asked.
  const fit = useRef<(() => void) | null>(null);
  const panel = useHeightToScreenBottom<HTMLElement>(() => fit.current?.());
  // The card the pointer is on in the calendar: its property is marked here. Read last, so a hover redraws only the mark.
  const hovered = useHoveredVisit();
  // A task at a supply store carries its own place: it is no property the map holds.
  const hoveredPlace = hovered ? (positions.get(hovered.buildingId) ?? (hovered.place ? { id: hovered.buildingId, ...hovered.place } : null)) : null;

  return (
    <section
      aria-label={`Map of ${weekdayOf(date)}, ${formatScheduledDate(date)}`}
      className={cn(
        'bg-card flex h-[28rem] min-w-0 flex-col overflow-hidden rounded-xl border',
        // Always a column of its own beside the calendar, down to the bottom of the screen -- never under the AI suggestions card.
        'lg:sticky lg:top-[calc(var(--app-header-height)+1rem)] lg:h-[var(--panel-height,calc(100svh-var(--app-header-height)-2rem))]',
      )}
      // A click on the map leaves the small window open: the map is what its address is being looked at on.
      data-keeps-new-work=""
      ref={panel}
    >
      {/* The day and whose arrows are drawn, above the map: below it, the
          panel's foot sits past the bottom of the screen until the page is scrolled. */}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b px-3 py-2 text-xs">
        <span className="text-heading font-semibold">
          {weekdayOf(date)}, {formatScheduledDate(date)}
        </span>
        {only ? (
          <span className="flex items-center gap-1.5">
            <span className="text-heading font-medium">Only {only.name}</span>
            <button
              className="text-primary focus-visible:ring-ring/50 rounded-sm underline-offset-2 outline-none hover:underline focus-visible:ring-[3px]"
              onClick={only.onClear}
              type="button"
            >
              Show everyone
            </button>
          </span>
        ) : null}
        {runs.length ? (
          <span className="flex min-w-0 items-center gap-1.5">
            <span aria-hidden className="h-0.5 w-4 shrink-0 rounded-full" style={{ backgroundColor: ARROW_BLUE }} />
            {runs.map((run) => run.name).join(' · ')}
          </span>
        ) : (
          <span className="text-muted-foreground">
            {assignments.isLoading ? 'Loading the day…' : 'Nobody shown has a stop with a place on the map.'}
          </span>
        )}
        {focus ? (
          <span className={pointed ? 'text-heading font-medium' : 'text-warning'} role="status">
            {pointed
              ? `Pointing to ${focus.label}${focus.note ? ` · ${focus.note}` : ''}`
              : locations.data
                ? `${focus.label} has no place on the map yet`
                : `Finding ${focus.label}…`}
          </span>
        ) : null}
        {draft ? (
          <span className={draftPlace ? 'text-heading font-medium' : 'text-warning'} data-testid="draft-on-map" role="status">
            {draftPlace
              ? `New work at ${draft.label} · ${draftLabel(draft)}${draft.person ? ` · ${draft.person}` : ''}`
              : locations.data
                ? `${draft.label} has no place on the map yet`
                : `Finding ${draft.label}…`}
          </span>
        ) : null}
        {people.length ? (
          <span className="flex items-center gap-1.5" data-testid="now-on-map">
            <span aria-hidden className="bg-map-technician size-2.5 shrink-0 rounded-full" />
            Where {people.length === 1 ? 'the technician is' : 'technicians are'} now
          </span>
        ) : null}
        {unplaced.length ? (
          // Which, and why: opened by whoever wants to know, and out of the way otherwise.
          <details className="text-muted-foreground basis-full" data-testid="not-on-map">
            <summary className="hover:text-heading cursor-pointer">
              {unplaced.length} on the calendar {unplaced.length === 1 ? 'is' : 'are'} not on the map: no place for{' '}
              {unplaced.length === 1 ? 'it' : 'them'} yet
            </summary>
            <ul className="mt-1 grid max-h-32 gap-1 overflow-y-auto">
              {unplaced.map((card) => (
                <li key={card.key}>
                  <span className="text-heading font-medium">{card.name}</span>
                  <span> · {NOT_ON_MAP_WORDS[card.reason]}</span>
                </li>
              ))}
            </ul>
          </details>
        ) : null}
      </div>
      <div className="min-h-0 flex-1">
        <ConsoleMap
          fit={fit}
          initialView={{ latitude: OFFICE.latitude, longitude: OFFICE.longitude, zoom: 9 }}
          // Ringed, drawn over the rest and its window opened, as a property picked from a list is.
          portfolio={{ properties: dayProperties, highlighted, visits, pins, searched: ringed, selectedPropertyId: pointed?.id ?? null }}
        >
          <ArrowsLayer runs={runs} suggested={suggested} />
          {tasks.map((task) => (
            <TaskPinMark key={task.id} task={task} />
          ))}
          <PointTo place={pointed} points={framed} />
          {/* After the suggestion's, so an address just chosen is brought into view with the day. */}
          <PointTo place={draftPlace} points={framed} />
          {draft && draftPlace ? <DraftMark label={draftLabel(draft)} person={draft.person} place={draftPlace} /> : null}
          {hovered && hoveredPlace ? (
            <HoverMark
              done={hovered.done}
              beating={Boolean(hovered.waiting)}
              person={hovered.person ?? null}
              label={hovered.label ?? `${weekdayOf(hovered.date)} ${dayOfMonth(hovered.date)} ${hovered.time ?? 'Anytime'}`}
              place={hoveredPlace}
            />
          ) : null}
          {/* How sure the phone is of where it is, to scale, as on the Technician map: only for a vague position. */}
          <AccuracyLayer positions={vague} />
          {people.map((mark) => (
            <TechnicianMarker
              dim={false}
              key={mark.person.technicianId}
              label={mark.label}
              motion={mark.motion}
              onSelect={openOnTechnicianMap}
              position={mark.person.position}
              selected={false}
              status={mark.status}
            />
          ))}
          <FrameDay date={date} only={onlyKey} points={framed} />
        </ConsoleMap>
      </div>
    </section>
  );
}

/**
 * One of the day's tasks, pinned where its address is: Jobber's pin for a visit, as its map draws a task.
 * Looked at, not clicked -- the task opens from its card -- and named on a hover.
 */
function TaskPinMark({ task }: { task: TaskPin }) {
  return (
    <Marker anchor="center" latitude={task.latitude} longitude={task.longitude} style={{ zIndex: 96 }}>
      <span className="block" data-task-pin={task.id} title={task.title}>
        <VisitPin kind={task.kind} />
      </span>
    </Marker>
  );
}

/**
 * How far from the top of the map a pin must be for its label to go over it:
 * the map's own buttons are in the first 48px, and the label and the ring
 * under it take 44 more.
 */
const HOVER_LABEL_ROOM_PX = 96;
/** Half the widest label, "Wed 10 12:30 PM" with its tick: nearer a side of the map than this, a centred label is cut. */
const HOVER_LABEL_HALF_PX = 68;

/**
 * Where a pin's label goes so that all of it is on the map: under the pin when
 * the pin is near the top, and from the pin's own edge inwards when it is near
 * a side. `at` is the pin on the map, in pixels from its top left corner.
 */
export function hoverLabelPlace(at: { x: number; y: number } | null, mapWidth: number) {
  if (!at) return { under: false, side: 'centre' as const };
  const side = at.x < HOVER_LABEL_HALF_PX ? 'left' : at.x > mapWidth - HOVER_LABEL_HALF_PX ? 'right' : 'centre';
  return { under: at.y < HOVER_LABEL_ROOM_PX, side } as const;
}

const stopKey = ([latitude, longitude]: Point) => `${latitude},${longitude}`;

/**
 * Whether a stop has joined the day that the map is not showing: one not among
 * those it had `before`, and out of view. Stops that leave, and stops that
 * arrive where the map is already looking, move nothing.
 */
export function joinedOutOfView(
  before: ReadonlySet<string>,
  points: readonly Point[],
  inView: (point: Point) => boolean,
): boolean {
  return points.some((point) => !before.has(stopKey(point)) && !inView(point));
}

/** Whether the map is already showing every stop: going to another day then moves only the pins. */
export function allInView(points: readonly Point[], inView: (point: Point) => boolean): boolean {
  return points.every(inView);
}

/**
 * Frames the day's stops when the map opens, and on another day only when one
 * of its stops is out of view (2026-12-15) -- Jobber's map keeps its place
 * from day to day, and ours jumped to fit each one. Until then it was: frames
 * the day's stops when the day changes or its stops first arrive, so
 * the map does not jump while somebody is looking at a street. And when one
 * person is picked in the calendar, or let go: the map was asked for their
 * stops, so it goes to them once.
 *
 * It also widens to the day again when a stop joins it out of view
 * (2026-12-07): a Type, Team or Status brought back in the calendar's filters
 * added pins the map did not show, and nothing said they were there. A re-read
 * that brings the same stops, a stop that leaves, and one that arrives where
 * the map is already looking still move nothing.
 */
function FrameDay({ date, only, points }: { date: string; only: string | null; points: readonly Point[] }) {
  const { current: map } = useMap();
  const latest = useRef(points);
  latest.current = points;
  const key = `${date}:${points.length > 0}:${only ?? ''}`;
  // Whose stops the map was last framed on: null until it has been framed once.
  const framedFor = useRef<{ only: string | null } | null>(null);
  useEffect(() => {
    if (!map || !latest.current.length) return;
    const again = framedFor.current !== null && framedFor.current.only === only;
    framedFor.current = { only };
    // Another day of the same people (the office, 2026-12-15, with Jobber's map beside ours: "i dont
    // like the map like i kinda refresh unlike jobber only the pins move"): the map stays where it is
    // looking, and only the pins change, while every stop of the day is in view.
    if (again) {
      const bounds = map.getBounds();
      if (bounds && allInView(latest.current, ([latitude, longitude]) => bounds.contains([longitude, latitude]))) return;
    }
    fitTo(map, latest.current, 48, DAY_MAX_ZOOM);
  }, [map, key, only]);

  // The stops themselves, as words: the same stops read again are the same words, and nothing runs.
  const stops = points.map(stopKey).sort().join('|');
  const framed = useRef<{ key: string; stops: ReadonlySet<string> } | null>(null);
  useEffect(() => {
    if (!map) return;
    const before = framed.current;
    framed.current = { key, stops: new Set(latest.current.map(stopKey)) };
    // The day, or whose it is, has just been framed above.
    if (!before || before.key !== key) return;
    const bounds = map.getBounds();
    if (!bounds || !joinedOutOfView(before.stops, latest.current, ([latitude, longitude]) => bounds.contains([longitude, latitude]))) return;
    fitTo(map, latest.current, 48, DAY_MAX_ZOOM);
  }, [map, key, stops]);
  return null;
}

/**
 * Jobber's mark on the pin of the visit the pointer is on in the calendar: a
 * ring round it and a small label over it with the day and the time, a tick
 * once it is done. Drawn over the pins, and never in the pointer's way. The map
 * does not move for it -- the pointer crosses cards too fast for that.
 *
 * The label goes under the pin where there is no room over it (2026-12-07):
 * for a pin near the top of the map it lay under the map's own buttons. Beside
 * a side of the map it starts at the pin's edge, where centred it was cut off.
 *
 * `beating` is a card of the Unscheduled panel or the AI suggestions
 * (2026-12-21): a second ring spreads out from the pin and fades, over and
 * over, so the pin is found among the day's without the map zooming to it.
 * Still for somebody who has asked their system for less motion; the ring and
 * the label are there either way.
 */
export function HoverMark({
  place,
  label,
  done,
  beating = false,
  person = null,
}: {
  /** A property, or a task's own place. */
  place: Pick<PropertyPosition, 'id' | 'latitude' | 'longitude'>;
  label: string;
  done: boolean;
  beating?: boolean;
  /** Who is on the visit: their initials go on the pin, as Jobber's. */
  person?: string | null;
}) {
  const { current: map } = useMap();
  const { under, side } = hoverLabelPlace(
    map ? map.project([place.longitude, place.latitude]) : null,
    map ? map.getContainer().clientWidth : 0,
  );
  // Jobber's label, which its pin opens into: dark green for a visit on a day, red for one on none. It was a
  // thin white ring and a white label, lost among the ninety red pins of Unscheduled (the office, 2026-12-23:
  // "when i highlight it does not show on map").
  const tone = beating ? '#c62828' : '#2f6f1e';
  return (
    <Marker anchor="center" latitude={place.latitude} longitude={place.longitude} style={{ zIndex: 120, pointerEvents: 'none' }}>
      <span className="pointer-events-none relative block size-9" data-hover-mark={place.id}>
        {/* The pin's own colours, not the theme's: it is read on the map's ground, light or dark, as the pins are. */}
        {beating ? (
          <span
            className="absolute -inset-1 animate-ping rounded-full motion-reduce:animate-none"
            data-hover-beat=""
            style={{ border: `4px solid ${tone}` }}
          />
        ) : null}
        {person ? (
          // Jobber's: the pin opens into a larger disc with the initials of whoever is on the visit.
          <span
            className="absolute -inset-0.5 flex items-center justify-center rounded-full text-sm leading-none font-semibold"
            data-hover-initials=""
            style={{ background: '#5b6b7a', border: '2px solid #fff', boxShadow: '0 1px 4px rgba(0,0,0,0.45)', color: '#fff' }}
          >
            {initials(person)}
          </span>
        ) : (
          <span
            className="absolute -inset-1 rounded-full"
            style={{ border: `4px solid ${tone}`, boxShadow: '0 0 0 2px #fff, 0 0 0 4px rgba(0,0,0,0.3)' }}
          />
        )}
        {beating ? (
          // Jobber's pin for work on no day, inside the ring. A suggestion nobody has picked has no pin of
          // its own on the map, and its ring stood round nothing (the office, 2026-12-23: "make the ui
          // not just red circle").
          <span className="absolute inset-0 flex items-center justify-center" data-hover-pin="">
            <VisitPin kind="unscheduled" />
          </span>
        ) : null}
        <span
          className={cn(
            'absolute flex items-center gap-1 rounded-md px-2 py-1 text-xs leading-4 font-bold whitespace-nowrap shadow-lg',
            under ? 'top-full mt-2' : 'bottom-full mb-2',
            side === 'left' ? 'left-0' : side === 'right' ? 'right-0' : 'left-1/2 -translate-x-1/2',
          )}
          data-hover-label={under ? 'under' : 'over'}
          style={{ border: '2px solid #fff', background: tone, color: '#fff' }}
        >
          {done ? <CheckIcon aria-hidden className="size-3" /> : null}
          {label}
        </span>
      </span>
    </Marker>
  );
}

/** "Tue 15 6:45 AM", "Wed 16 Anytime": the draft's own day and time, as Jobber labels its pin. */
const draftLabel = (draft: { date: string; startTime: string | null }) =>
  `${weekdayOf(draft.date)} ${dayOfMonth(draft.date)} ${draftClock(draft.startTime)}`;

/**
 * Jobber's pin for the work being typed into its small window (the office,
 * 2026-12-15, with Jobber's map: "it shows the icon in map ... when i change
 * the date the icon stays"): the person's initials on a disc where the address
 * is, and a label over it with the form's day and time. Not one of the day's
 * pins -- nothing is saved yet -- so it is drawn over them, takes no click,
 * and has no arrow: it is beside the routes, to be compared with them.
 */
/** A place on the map: a property, or the place of a store or a task that is none. */
type Placed = Pick<PropertyPosition, 'id' | 'latitude' | 'longitude'>;

export function DraftMark({ place, label, person }: { place: Placed; label: string; person: string | null }) {
  const { current: map } = useMap();
  const { under, side } = hoverLabelPlace(
    map ? map.project([place.longitude, place.latitude]) : null,
    map ? map.getContainer().clientWidth : 0,
  );
  return (
    <Marker anchor="center" latitude={place.latitude} longitude={place.longitude} style={{ zIndex: 130, pointerEvents: 'none' }}>
      <span className="pointer-events-none relative block size-8" data-draft-mark={place.id}>
        {/* The pin's own colours, not the theme's, as the hover mark's are. */}
        {/* Their initials on the pin itself, as Jobber's "EH" (2026-12-15: "add initial on pin not circle
            only"). The pin's own colours: the theme's disc was dark on dark here, and read as an empty ring. */}
        <span
          className="absolute inset-0 flex items-center justify-center rounded-full text-[11px] leading-none font-bold"
          data-draft-initials=""
          style={{ background: '#d9f5cf', border: '2px solid #3f6f3c', boxShadow: '0 0 0 2px rgba(0,0,0,0.35)', color: '#234a21' }}
        >
          {person ? initials(person) : <PlusIcon aria-hidden className="size-4" />}
        </span>
        <span
          className={cn(
            'absolute rounded-sm px-1.5 py-0.5 text-[11px] leading-4 font-medium whitespace-nowrap shadow-md',
            under ? 'top-full mt-1' : 'bottom-full mb-1',
            side === 'left' ? 'left-0' : side === 'right' ? 'right-0' : 'left-1/2 -translate-x-1/2',
          )}
          style={{ border: '1px solid #3f6f3c', background: '#d9f5cf', color: '#234a21' }}
        >
          {label}
        </span>
      </span>
    </Marker>
  );
}

/** Brings a property the page points to into view, each time a different one is picked, without zooming in. */
function PointTo({ place, points }: { place: Placed | null; points: readonly Point[] }) {
  const { current: map } = useMap();
  const id = place?.id ?? null;
  const latest = useRef({ place, points });
  latest.current = { place, points };
  useEffect(() => {
    const { place: to, points: all } = latest.current;
    if (!map || !to) return;
    // Never zoomed in (the office, 2026-12-01: "when i click a card ... it should not zoom in"). The map
    // stays as it is while the pin is in view; out of view, it widens to hold the day and the pin together.
    if (map.getBounds()?.contains([to.longitude, to.latitude])) return;
    fitTo(map, all.length ? [...all] : [[to.latitude, to.longitude]], 48, DAY_MAX_ZOOM);
  }, [map, id]);
  return null;
}

const ARROW_IMAGE = 'schedule-arrow-head';
/** The head as drawn, in screen pixels, and at twice that for a sharp edge. */
const HEAD = 12;

/** Jobber's arrowhead, pointing north: two open strokes, not a filled head. The symbol layer turns it to each line's bearing. */
function arrowHead(): ImageData | null {
  const size = HEAD * 2;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const pen = canvas.getContext('2d');
  if (!pen) return null;
  pen.strokeStyle = ARROW_BLUE;
  pen.lineWidth = ARROW_WIDTH * 2;
  pen.lineCap = 'round';
  pen.lineJoin = 'round';
  pen.beginPath();
  pen.moveTo(5, size - 7);
  pen.lineTo(size / 2, 5);
  pen.lineTo(size - 5, size - 7);
  pen.stroke();
  return pen.getImageData(0, 0, size, size);
}

/** Where a leg's arrowheads go, as Jobber's: half way along it, and where it arrives. */
export function arrowHeads(arrows: readonly { from: Point; to: Point; bearing: number }[]) {
  return arrows.flatMap((arrow) => [
    { at: [(arrow.from[0] + arrow.to[0]) / 2, (arrow.from[1] + arrow.to[1]) / 2] as Point, bearing: arrow.bearing, arriving: false },
    { at: arrow.to, bearing: arrow.bearing, arriving: true },
  ]);
}

/**
 * The arrows: a fine line a leg, with a head half way and one where it arrives. Drawn by the map from
 * what it is given -- nothing is asked of Mapbox for them.
 *
 * The head is an image the map is handed when it asks for one, which it does
 * again after the base map is changed (Roadmap, Satellite) and its images are
 * gone with the old style.
 */
const ArrowsLayer = memo(function ArrowsLayer({
  runs,
  suggested = null,
}: {
  runs: readonly Run[];
  /** A visit that is only suggested: its arrow is dashed, so it is not read as part of anybody's day. */
  suggested?: { from: Point; to: Point } | null;
}) {
  const { current: map } = useMap();
  useEffect(() => {
    if (!map) return;
    const give = () => {
      if (map.hasImage(ARROW_IMAGE)) return;
      const head = arrowHead();
      if (head) map.addImage(ARROW_IMAGE, head, { pixelRatio: 2 });
    };
    const onMissing = (event: { id: string }) => {
      if (event.id === ARROW_IMAGE) give();
    };
    give();
    map.on('styleimagemissing', onMissing);
    return () => {
      map.off('styleimagemissing', onMissing);
    };
  }, [map]);

  const { lines, heads } = useMemo(() => {
    const arrows = runArrows(runs);
    const extra = suggested ? [{ ...suggested, bearing: bearing(suggested.from, suggested.to) }] : [];
    return {
      lines: featureCollection([
        ...arrows.map((arrow) => lineFeature([arrow.from, arrow.to], { suggested: false })),
        ...extra.map((arrow) => lineFeature([arrow.from, arrow.to], { suggested: true })),
      ]),
      heads: featureCollection(
        arrowHeads([...arrows, ...extra]).map((head) => pointFeature(head.at[0], head.at[1], { bearing: head.bearing, arriving: head.arriving })),
      ),
    };
  }, [runs, suggested]);

  return (
    <>
      <Source data={lines} id="schedule-arrows" type="geojson">
        <Layer
          filter={['!=', ['get', 'suggested'], true]}
          id="schedule-arrow-lines"
          layout={{ 'line-cap': 'round', 'line-join': 'round' }}
          paint={{ 'line-color': ARROW_BLUE, 'line-width': ARROW_WIDTH, 'line-opacity': 0.95 }}
          type="line"
        />
        <Layer
          filter={['==', ['get', 'suggested'], true]}
          id="schedule-arrow-suggested"
          layout={{ 'line-cap': 'butt', 'line-join': 'round' }}
          paint={{ 'line-color': ARROW_BLUE, 'line-width': ARROW_WIDTH, 'line-opacity': 0.95, 'line-dasharray': [2, 1.5] }}
          type="line"
        />
      </Source>
      <Source data={heads} id="schedule-arrow-heads" type="geojson">
        <Layer
          id="schedule-arrow-heads"
          layout={{
            'icon-image': ARROW_IMAGE,
            'icon-rotate': ['get', 'bearing'],
            'icon-rotation-alignment': 'map',
            // Back from the stop it arrives at, so the head shows beside the pin and not under it; the one half way is on its spot.
            'icon-offset': ['case', ['get', 'arriving'], ['literal', [0, HEAD + 10]], ['literal', [0, 0]]],
            'icon-allow-overlap': true,
            'icon-ignore-placement': true,
          }}
          type="symbol"
        />
      </Source>
    </>
  );
});
