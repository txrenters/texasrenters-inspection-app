import type { AssignedStop, CurrentVisit, DayReading, DayReadingPlace, DayStretch } from '@texasrenters/shared';
import { haversineMeters, isFinishedStatus } from '@texasrenters/shared';

/**
 * One technician's day as the map's panel lists it (the canvas the office
 * approved on 2026-12-10): each stretch at a property as a card, and what
 * happened between two of them -- the drive, a silent phone, a stop -- as
 * one row with a chip for each.
 *
 * Read from `DayReading`, the timesheet's own reading of the same positions,
 * so the panel and the timesheet never disagree about a minute.
 */

/** At a property: one card. */
export interface DayVisitItem {
  type: 'visit';
  key: string;
  placeId: string;
  place: DayReadingPlace | null;
  startedAt: string;
  endedAt: string;
  seconds: number;
  /** They had been here already today: "Back at". */
  returned: boolean;
  /** On site at this property all day, this stretch included. */
  placeSeconds: number;
  /** The app's visits there, in the order they were booked. */
  stops: AssignedStop[];
}

/** Between two properties, or out of one and back: "Between jobs" or "Away". */
export interface DayBetweenItem {
  type: 'between';
  key: string;
  /** Out of a property and back into the same one. */
  away: boolean;
  fromPlaceId: string | null;
  toPlaceId: string | null;
  startedAt: string;
  endedAt: string;
  seconds: number;
  pieces: DayStretch[];
}

/** A visit the positions cannot time: no location on file, or never seen there. */
export interface DayUntimedItem {
  type: 'untimed';
  key: string;
  stop: AssignedStop;
  /** When it was marked done, which is where it goes in the list. */
  at: string | null;
}

export type DayItem = DayVisitItem | DayBetweenItem | DayUntimedItem;

/**
 * The day so far, in the order it happened.
 *
 * A finished visit with no stretch on site -- its property has no location,
 * or the phone never put them inside its circle -- is listed at the time it
 * was marked done, and says it was not timed rather than vanishing.
 */
export function readDay(reading: DayReading, stops: readonly AssignedStop[]): DayItem[] {
  const places = new Map(reading.places.map((place) => [place.id, place]));
  const stopsAt = new Map<string, AssignedStop[]>();
  for (const stop of stops)
    if (stop.buildingId) stopsAt.set(stop.buildingId, [...(stopsAt.get(stop.buildingId) ?? []), stop]);

  const onSiteAt = new Map<string, number>();
  for (const stretch of reading.stretches)
    if (stretch.kind === 'ONSITE' && stretch.placeId)
      onSiteAt.set(stretch.placeId, (onSiteAt.get(stretch.placeId) ?? 0) + stretch.seconds);

  const items: DayItem[] = [];
  const seen = new Set<string>();
  let between: DayStretch[] = [];
  let lastPlace: string | null = null;
  const closeBetween = (toPlaceId: string | null) => {
    if (!between.length) return;
    const first = between[0]!;
    const last = between[between.length - 1]!;
    items.push({
      type: 'between',
      key: `between:${first.startedAt}`,
      away: Boolean(lastPlace && lastPlace === toPlaceId),
      fromPlaceId: lastPlace,
      toPlaceId,
      startedAt: first.startedAt,
      endedAt: last.endedAt,
      seconds: between.reduce((sum, piece) => sum + piece.seconds, 0),
      pieces: between,
    });
    between = [];
  };

  for (const stretch of reading.stretches) {
    if (stretch.kind !== 'ONSITE' || !stretch.placeId) {
      between.push(stretch);
      continue;
    }
    closeBetween(stretch.placeId);
    items.push({
      type: 'visit',
      key: `visit:${stretch.startedAt}`,
      placeId: stretch.placeId,
      place: places.get(stretch.placeId) ?? null,
      startedAt: stretch.startedAt,
      endedAt: stretch.endedAt,
      seconds: stretch.seconds,
      returned: seen.has(stretch.placeId),
      placeSeconds: onSiteAt.get(stretch.placeId) ?? stretch.seconds,
      stops: stopsAt.get(stretch.placeId) ?? [],
    });
    seen.add(stretch.placeId);
    lastPlace = stretch.placeId;
  }
  closeBetween(null);

  // Done, and nowhere on the day's positions.
  const untimed: DayUntimedItem[] = stops
    .filter((stop) => isFinishedStatus(stop.status) && !(stop.buildingId && onSiteAt.has(stop.buildingId)))
    .map((stop) => ({ type: 'untimed', key: `untimed:${stop.inspectionId}`, stop, at: stop.finishedAt }));
  const at = (item: DayItem) => {
    const iso = item.type === 'untimed' ? item.at : item.startedAt;
    const ms = iso ? Date.parse(iso) : Number.NaN;
    return Number.isFinite(ms) ? ms : Number.POSITIVE_INFINITY;
  };
  return [...items, ...untimed].sort((left, right) => at(left) - at(right));
}

/** Where a stop is from the property they had just left: "2.4 km from …". */
export function stopDistanceFrom(
  stretch: DayStretch,
  place: Pick<DayReadingPlace, 'latitude' | 'longitude'> | null | undefined,
): number | null {
  if (!stretch.stop || !place) return null;
  return haversineMeters(
    { latitude: place.latitude, longitude: place.longitude },
    { latitude: stretch.stop.latitude, longitude: stretch.stop.longitude },
  );
}

/** Below this a silence is the phone catching its breath, not a gap in the day. */
export const SILENCE_WORTH_A_NOTE_SECONDS = 15 * 60;
/** And this far apart before and after it, nobody can say where they were. */
export const SILENCE_WORTH_A_NOTE_METERS = 1_000;

/** A silence long and far enough to say plainly that where they were is not known. */
export function unknownSilence(pieces: readonly DayStretch[]): DayStretch | null {
  return (
    pieces.find(
      (piece) =>
        piece.kind === 'GENERAL' &&
        piece.seconds >= SILENCE_WORTH_A_NOTE_SECONDS &&
        (piece.distanceMeters ?? 0) >= SILENCE_WORTH_A_NOTE_METERS,
    ) ?? null
  );
}

/** How close to a stop a visit must be marked done for the stop to be offered as its place. */
const DONE_DURING_STOP_SLACK_MS = 10 * 60_000;

/**
 * The stop a visit with no location on file was probably done at: the one
 * whose time contains, or ends within ten minutes of, the moment it was
 * marked done. Null unless exactly one stop fits, and only one the timesheet
 * has written down, since its row is what the property's place is read from.
 */
export function stopItWasDoneAt(stop: AssignedStop, reading: DayReading): DayStretch | null {
  const done = stop.finishedAt ? Date.parse(stop.finishedAt) : Number.NaN;
  if (!Number.isFinite(done)) return null;
  const fits = reading.stretches.filter(
    (stretch) =>
      stretch.kind === 'STOP' &&
      stretch.stop?.id &&
      Date.parse(stretch.startedAt) <= done &&
      done <= Date.parse(stretch.endedAt) + DONE_DURING_STOP_SLACK_MS,
  );
  return fits.length === 1 ? fits[0]! : null;
}

/**
 * The day bar: each stretch's share of the day, in time order, for the strip
 * at the head of the panel. Shares under half a percent are dropped; they are
 * not visible, and leaving them out keeps the bar quiet.
 */
export function dayBar(reading: DayReading): { kind: DayStretch['kind']; share: number; key: string }[] {
  const first = reading.stretches[0];
  const last = reading.stretches[reading.stretches.length - 1];
  if (!first || !last) return [];
  const span = Date.parse(last.endedAt) - Date.parse(first.startedAt);
  if (span <= 0) return [];
  return reading.stretches
    .map((stretch) => ({
      kind: stretch.kind,
      share: (Date.parse(stretch.endedAt) - Date.parse(stretch.startedAt)) / span,
      key: stretch.startedAt,
    }))
    .filter((part) => part.share >= 0.005);
}

/** What a piece of the trail was: one of the four, or outside the counted day. */
export type TrailKind = DayStretch['kind'] | 'OUTSIDE';

/** The colours the canvas drew them in (2026-12-10); general time and outside are drawn dotted and dashed. */
export const TRAIL_KIND_COLOR: Record<TrailKind, string> = {
  ONSITE: '#8acc33',
  DRIVING: '#3b8fe8',
  STOP: '#f59e0b',
  GENERAL: '#a9b7bc',
  OUTSIDE: '#7a8b91',
};

/**
 * The selected technician's trail in the four kinds of time.
 *
 * Each piece takes the kind of the minute it ends in -- just before it, so
 * the drive into a stop is a drive and the drive out of it is too. Before the
 * first arrival is outside the counted day; after the last departure is a
 * drive while the day is happening and outside it once it is over. A silence
 * long and far enough to break the trail is drawn straight across, as general
 * time.
 */
export function trailByKind(
  segments: readonly { points: [number, number][]; times?: number[] }[],
  reading: DayReading,
  live: boolean,
): { kind: TrailKind; points: [number, number][] }[] {
  const stretches = reading.stretches.map((stretch) => ({
    kind: stretch.kind,
    start: Date.parse(stretch.startedAt),
    end: Date.parse(stretch.endedAt),
  }));
  const first = stretches[0]?.start ?? Number.POSITIVE_INFINITY;
  const last = stretches[stretches.length - 1]?.end ?? Number.NEGATIVE_INFINITY;
  const kindAt = (at: number): TrailKind => {
    if (at < first) return 'OUTSIDE';
    if (at >= last) return live ? 'DRIVING' : 'OUTSIDE';
    return stretches.find((stretch) => stretch.start <= at && at < stretch.end)?.kind ?? 'GENERAL';
  };

  const lines: { kind: TrailKind; points: [number, number][] }[] = [];
  const add = (kind: TrailKind, from: [number, number], to: [number, number]) => {
    const open = lines[lines.length - 1];
    const end = open?.points[open.points.length - 1];
    if (open && open.kind === kind && end === from) open.points.push(to);
    else lines.push({ kind, points: [from, to] });
  };

  let previous: { point: [number, number]; at: number } | null = null;
  for (const segment of segments) {
    const times = segment.times;
    // A server older than the times: nothing to colour by.
    if (!times || times.length < segment.points.length - 1) return [];
    const at = (index: number) => times[index] ?? Number.POSITIVE_INFINITY;
    const start = segment.points[0];
    if (previous && start) {
      const across = kindAt(at(0) - 1);
      add(across === 'OUTSIDE' ? 'OUTSIDE' : 'GENERAL', previous.point, start);
    }
    for (let index = 1; index < segment.points.length; index += 1)
      add(kindAt(at(index) - 1), segment.points[index - 1]!, segment.points[index]!);
    const end = segment.points[segment.points.length - 1];
    if (end) previous = { point: end, at: at(segment.points.length - 1) };
  }
  return lines;
}

/**
 * The reading as it stands now, for a technician still at the property they
 * were last read at: that stay runs to the moment the visit's card counts to.
 *
 * The reading ends at the phone's last position, and an iPhone indoors sends
 * none for most of a visit. The visit's card and the box on the map count the
 * visit under way to now, however old that position is (`projectRemainder`'s
 * `current`). A first rule that stopped at fifteen minutes left the panel
 * saying "On site 41 min" from the last position at 8:44, beside a card and a
 * box saying 1 hr 21 min (production, 2026-12-10).
 *
 * So it follows the card exactly: only when the card has a visit under way,
 * at the place of the reading's last stay, and only up to the moment the card
 * was counted at -- the two are read together and move together. Otherwise
 * the reading as it came: a stay that ended is not stretched, and a day that
 * is over has no visit under way.
 */
export function readingToNow(
  reading: DayReading | null,
  current: CurrentVisit | null | undefined,
): DayReading | null {
  const last = reading?.stretches[reading.stretches.length - 1];
  if (!reading || !last || !current || last.kind !== 'ONSITE' || last.placeId !== current.placeId) return reading;
  const until = Date.parse(current.arrivedAt) + current.onSiteSeconds * 1000;
  const extra = Math.floor((until - Date.parse(last.endedAt)) / 1000);
  if (!(extra > 0)) return reading;
  return {
    ...reading,
    stretches: [
      ...reading.stretches.slice(0, -1),
      { ...last, endedAt: new Date(Date.parse(last.endedAt) + extra * 1000).toISOString(), seconds: last.seconds + extra },
    ],
    totals: { ...reading.totals, onSiteSeconds: reading.totals.onSiteSeconds + extra },
  };
}

/** How fresh the last position at a property has to be for them to be there now. */
export const HERE_NOW_MS = 15 * 60_000;

/**
 * The day's properties in the order they were first reached, each with all
 * its time on site that day: the numbers the map writes beside them.
 */
export function placesInOrder(
  reading: DayReading,
): { place: DayReadingPlace; order: number; onSiteSeconds: number }[] {
  const places = new Map(reading.places.map((place) => [place.id, place]));
  const reached = new Map<string, { place: DayReadingPlace; order: number; onSiteSeconds: number }>();
  for (const stretch of reading.stretches) {
    if (stretch.kind !== 'ONSITE' || !stretch.placeId) continue;
    const place = places.get(stretch.placeId);
    if (!place) continue;
    const known = reached.get(place.id);
    if (known) known.onSiteSeconds += stretch.seconds;
    else reached.set(place.id, { place, order: reached.size + 1, onSiteSeconds: stretch.seconds });
  }
  return [...reached.values()];
}

/**
 * A stop on the day, by the timesheet's row: the stretch, with what kind of
 * place it was, and the property they had come from and how far that is --
 * what the stop's window on the map says beside its name and times.
 */
export function stopOnTheDay(
  reading: DayReading,
  stopId: string,
): { stretch: DayStretch; from: DayReadingPlace | null; meters: number | null } | null {
  const places = new Map(reading.places.map((place) => [place.id, place]));
  let from: DayReadingPlace | null = null;
  for (const stretch of reading.stretches) {
    if (stretch.kind === 'ONSITE' && stretch.placeId) from = places.get(stretch.placeId) ?? from;
    if (stretch.kind === 'STOP' && stretch.stop?.id === stopId)
      return { stretch, from, meters: stopDistanceFrom(stretch, from) };
  }
  return null;
}
