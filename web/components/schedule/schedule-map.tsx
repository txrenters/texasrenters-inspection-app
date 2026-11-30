'use client';

import { OFFICE, type JobberDayRow, type PropertyPosition } from '@texasrenters/shared';
import { memo, useEffect, useMemo, useRef } from 'react';
import { Layer, Source, useMap } from 'react-map-gl/mapbox';

import { ConsoleMap } from '@/components/console-map';
import { fitTo } from '@/components/map-camera';
import type { VisitPinKind } from '@/components/map-discs';
import { featureCollection, lineFeature, pointFeature } from '@/components/map-geometry';
import { visitsByProperty } from '@/lib/day-visits';
import { formatScheduledDate } from '@/lib/format';
import { useMapAssignments, usePropertyLocations } from '@/lib/queries';
import { peopleOf, statusGroup, technicianKey, weekdayOf } from '@/lib/schedule-calendar';
import { cn } from '@/lib/utils';

type Point = [number, number];
type Path = Point[];

/** Jobber's teal: every arrow on its map is this one colour. */
export const ARROW_TEAL = '#35b8cc';

export interface Run {
  technicianId: string;
  name: string;
  /** The day's stops in order, `[latitude, longitude]`: where the arrows go, and the frame. */
  stops: Path;
}

/**
 * Each technician's day as the map draws it: their stops that have a place, in
 * the order of their day. A stop with no place is left out, and so is a
 * technician with none at all.
 */
export function dayRuns(
  day: readonly { technicianId: string; displayName: string; stops: readonly { buildingId?: string | null }[] }[],
  positions: ReadonlyMap<string, PropertyPosition>,
): Run[] {
  return day
    .map((entry): Run => ({
      technicianId: entry.technicianId,
      name: entry.displayName,
      stops: entry.stops.flatMap((stop): Path => {
        const place = stop.buildingId ? positions.get(stop.buildingId) : undefined;
        return place ? [[place.latitude, place.longitude]] : [];
      }),
    }))
    .filter((run) => run.stops.length > 0);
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
  rows,
  hiddenTechnicians,
  beside = false,
  focus = null,
}: {
  /**
   * A property the page is pointing to -- a suggestion picked on the AI
   * suggestions card (2026-12-01). It is pinned and ringed whether or not it is
   * on the day shown, and the map moves to it. Its place comes from the
   * positions the map already has: pointing asks no provider anything.
   */
  focus?: { buildingId: string | null; label: string } | null;
  /** The AI suggestions card is open too: the two share the room beside the calendar, and the map takes what the card leaves. */
  beside?: boolean;
  date: string;
  /**
   * The day's visits as the calendar shows them -- its Team, Type and Status
   * filters applied, Jobber's own work included (2026-11-26: "it also shows the
   * property current in calendar"). The map pins these and nothing else.
   */
  rows: readonly JobberDayRow[];
  /** The calendar's Team filter: a technician hidden there has no arrows. */
  hiddenTechnicians: ReadonlySet<string>;
}) {
  const assignments = useMapAssignments(date);
  const locations = usePropertyLocations();
  const shown = useMemo(
    () => (assignments.data ?? []).filter((entry) => !hiddenTechnicians.has(technicianKey(entry.technicianId))),
    [assignments.data, hiddenTechnicians],
  );

  const { dayProperties, highlighted, visits, runs, unplaced, pins, pointed } = useMemo(() => {
    const positions = new Map<string, PropertyPosition>((locations.data ?? []).map((place) => [place.id, place]));
    const onDay = new Set(rows.flatMap((row) => (row.buildingId ? [row.buildingId] : [])));
    const pointed = focus?.buildingId ? (positions.get(focus.buildingId) ?? null) : null;
    const pins = pinsOf(rows);
    // Pointed to from the card and not on the day shown: work nobody is on yet, so that pin.
    if (pointed && !pins.has(pointed.id)) pins.set(pointed.id, 'unassigned');
    return {
      dayProperties: (locations.data ?? []).filter((place) => onDay.has(place.id) || place.id === pointed?.id),
      highlighted: onDay,
      pointed,
      visits: visitsByProperty(shown),
      runs: dayRuns(shown, positions),
      pins,
      // On the calendar but with no place to pin: no building, or one not yet placed.
      unplaced: locations.data ? rows.filter((row) => !row.buildingId || !positions.has(row.buildingId)).length : 0,
    };
  }, [focus?.buildingId, locations.data, rows, shown]);
  const ringed = useMemo(() => (pointed ? new Set([pointed.id]) : null), [pointed]);

  return (
    <section
      aria-label={`Map of ${weekdayOf(date)}, ${formatScheduledDate(date)}`}
      className={cn(
        'bg-card flex h-[28rem] min-w-0 flex-col overflow-hidden rounded-xl border',
        beside
          ? 'lg:h-[calc(60svh-var(--app-header-height)/2-3rem)] 2xl:sticky 2xl:top-[calc(var(--app-header-height)+1rem)] 2xl:h-[calc(100svh-var(--app-header-height)-2rem)]'
          : 'lg:sticky lg:top-[calc(var(--app-header-height)+1rem)] lg:h-[calc(100svh-var(--app-header-height)-2rem)]',
      )}
    >
      {/* The day and whose arrows are drawn, above the map: below it, the
          panel's foot sits past the bottom of the screen until the page is scrolled. */}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b px-3 py-2 text-xs">
        <span className="text-heading font-semibold">
          {weekdayOf(date)}, {formatScheduledDate(date)}
        </span>
        {runs.length ? (
          <span className="flex min-w-0 items-center gap-1.5">
            <span aria-hidden className="h-0.5 w-4 shrink-0 rounded-full" style={{ backgroundColor: ARROW_TEAL }} />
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
              ? `Pointing to ${focus.label}`
              : locations.data
                ? `${focus.label} has no place on the map yet`
                : `Finding ${focus.label}…`}
          </span>
        ) : null}
        {unplaced ? (
          <span className="text-muted-foreground">
            {unplaced} on the calendar {unplaced === 1 ? 'is' : 'are'} not on the map: no place for {unplaced === 1 ? 'it' : 'them'} yet
          </span>
        ) : null}
      </div>
      <div className="min-h-0 flex-1">
        <ConsoleMap
          initialView={{ latitude: OFFICE.latitude, longitude: OFFICE.longitude, zoom: 9 }}
          // Ringed, drawn over the rest and its window opened, as a property picked from a list is.
          portfolio={{ properties: dayProperties, highlighted, visits, pins, searched: ringed, selectedPropertyId: pointed?.id ?? null }}
        >
          <ArrowsLayer runs={runs} />
          <PointTo place={pointed} />
          <FrameDay date={date} holding={pointed !== null} runs={runs} />
        </ConsoleMap>
      </div>
    </section>
  );
}

/**
 * Frames the day's stops when the day changes or its stops first arrive --
 * and only then, so the map does not jump while somebody is looking at a street.
 *
 * Not while a property is pointed to (`holding`). "Show on the map" with the
 * map off opens the map and points in one click, so the day's stops arrive
 * after PointTo has begun its flight -- and the frame, an instant jump, cut it
 * short and left the property's window hanging off the top edge (seen on
 * v2.5.277, 2026-11-30). Letting go does not re-frame the day: the map stays
 * where it was taken.
 */
function FrameDay({ date, holding, runs }: { date: string; holding: boolean; runs: readonly Run[] }) {
  const { current: map } = useMap();
  const points = runs.flatMap((run) => run.stops);
  const latest = useRef(points);
  latest.current = points;
  const held = useRef(holding);
  held.current = holding;
  const key = `${date}:${points.length > 0}`;
  useEffect(() => {
    if (!map || !latest.current.length || held.current) return;
    fitTo(map, latest.current, 48);
  }, [map, key]);
  return null;
}

/** Moves the map to a property the page points to, each time a different one is picked. */
function PointTo({ place }: { place: PropertyPosition | null }) {
  const { current: map } = useMap();
  const id = place?.id ?? null;
  const latest = useRef(place);
  latest.current = place;
  useEffect(() => {
    const to = latest.current;
    if (!map || !to) return;
    map.flyTo({ center: [to.longitude, to.latitude], zoom: Math.max(map.getZoom(), 12), duration: 800 });
  }, [map, id]);
  return null;
}

const ARROW_IMAGE = 'schedule-arrow-head';
/** The head as drawn, in screen pixels, and at twice that for a sharp edge. */
const HEAD = 14;

/** An arrowhead pointing north, in Jobber's teal: the symbol layer turns it to each line's bearing. */
function arrowHead(): ImageData | null {
  const size = HEAD * 2;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const pen = canvas.getContext('2d');
  if (!pen) return null;
  pen.fillStyle = ARROW_TEAL;
  pen.beginPath();
  pen.moveTo(size / 2, 2);
  pen.lineTo(size - 5, size - 4);
  pen.lineTo(size / 2, size - 10);
  pen.lineTo(5, size - 4);
  pen.closePath();
  pen.fill();
  return pen.getImageData(0, 0, size, size);
}

/**
 * The arrows: a line a leg, and a head where it arrives. Drawn by the map from
 * what it is given -- nothing is asked of Mapbox for them.
 *
 * The head is an image the map is handed when it asks for one, which it does
 * again after the base map is changed (Roadmap, Satellite) and its images are
 * gone with the old style.
 */
const ArrowsLayer = memo(function ArrowsLayer({ runs }: { runs: readonly Run[] }) {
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
    return {
      lines: featureCollection(arrows.map((arrow) => lineFeature([arrow.from, arrow.to]))),
      heads: featureCollection(arrows.map((arrow) => pointFeature(arrow.to[0], arrow.to[1], { bearing: arrow.bearing }))),
    };
  }, [runs]);

  return (
    <>
      <Source data={lines} id="schedule-arrows" type="geojson">
        <Layer
          id="schedule-arrow-lines"
          layout={{ 'line-cap': 'round', 'line-join': 'round' }}
          paint={{ 'line-color': ARROW_TEAL, 'line-width': 2, 'line-opacity': 0.95 }}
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
            // Back from the stop it arrives at, so the head shows beside the pin and not under it.
            'icon-offset': [0, HEAD + 6],
            'icon-allow-overlap': true,
            'icon-ignore-placement': true,
          }}
          type="symbol"
        />
      </Source>
    </>
  );
});
