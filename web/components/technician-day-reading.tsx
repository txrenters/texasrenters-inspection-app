'use client';

import type { AssignedStop, DayReading, DayReadingPlace, DayStretch } from '@texasrenters/shared';
import { CheckIcon, MapPinIcon, StoreIcon } from 'lucide-react';

import { SECTION_LABEL } from '@/components/panel';
import { STATUS_MAP } from '@/components/status-badge';
import { Button } from '@/components/ui/button';
import { INSPECTION_TYPE_CHILDREN } from '@/lib/admin-navigation';
import { businessTimeOfDay } from '@/lib/clock';
import {
  TRAIL_KIND_COLOR,
  dayBar,
  stopDistanceFrom,
  stopItWasDoneAt,
  unknownSilence,
  type DayBetweenItem,
  type DayItem,
  type DayUntimedItem,
  type DayVisitItem,
} from '@/lib/day-reading';
import { formatDistance, humanize } from '@/lib/format';
import { stopKind, stopTitle, type StopPlaceKind } from '@/lib/timesheet-queries';
import { cn } from '@/lib/utils';

/**
 * The technician's day in the four kinds of time, as the map's panel shows
 * it (the canvas the office approved on 2026-12-10): a bar of the day, the
 * four figures and their sum, and the day in order -- each stretch at a
 * property as a card, and the drive, a silent phone and the stops between two
 * of them as one row.
 *
 * Everything here is the timesheet's own reading of the same positions.
 * Nothing on it asks a provider anything.
 */

export const typeTitle = (type: string) =>
  INSPECTION_TYPE_CHILDREN.find((child) => child.type === type)?.title ?? humanize(type);
export const statusLabel = (status: string) => STATUS_MAP[status]?.label ?? humanize(status);

/**
 * A length of time where there are few pixels to say it in: "33 min", then
 * "1 h 06". Written out, "1 hr 30 min" ran under the figure beside it (seen on
 * the page, 2026-12-09).
 */
export function dayDuration(seconds: number) {
  return minutesText(Math.max(1, Math.round(seconds / 60)));
}

function minutesText(minutes: number) {
  if (minutes < 60) return `${minutes} min`;
  return `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, '0')}`;
}

/**
 * The whole minutes a kind of time is shown as: none is none, and any at all
 * is at least one. The sum is of these, so it adds up on the page -- adding
 * the seconds and rounding once gave "1 h 01 + 27 min + 26 min = 1 h 53"
 * (production, 2026-12-10), and a kind with none read "1 min".
 */
export const shownMinutes = (seconds: number) => (seconds > 0 ? Math.max(1, Math.round(seconds / 60)) : 0);

const time = (iso: string | null | undefined) => businessTimeOfDay(iso ?? null) ?? '–';

/** The four kinds, in the map's colours, as each is named and explained on the panel. */
const KIND = {
  ONSITE: { swatch: 'bg-[#8acc33]', label: 'On site', caption: 'at the day’s properties' },
  DRIVING: { swatch: 'bg-[#3b8fe8]', label: 'Driving', caption: 'moving between places' },
  STOP: { swatch: 'bg-[#f59e0b]', label: 'Stops', caption: 'stood still somewhere else' },
  GENERAL: {
    swatch: 'bg-[repeating-linear-gradient(135deg,#a9b7bc_0_3px,#7a8b91_3px_6px)]',
    label: 'General time',
    caption: 'phone silent, cannot tell',
  },
} as const;

/** What a stop was, in a few words: "fast food", "home", or its name. */
function stopWords(stop: DayStretch['stop']): string | null {
  if (!stop?.kind) return null;
  if (stop.kind === 'HOME') return 'home';
  const kind = stopKind({ place: { kind: stop.kind, name: stop.name, address: stop.address, category: stop.category } });
  return kind ? kind.toLowerCase() : stop.name;
}

const placeOf = (stop: DayStretch['stop']) =>
  stop?.kind
    ? { kind: stop.kind as StopPlaceKind, name: stop.name, address: stop.address, category: stop.category }
    : null;

/** The bar of the day and the four figures, with what they add up to. */
export function DayReadingFigures({ reading, live }: { reading: DayReading; live: boolean }) {
  const first = reading.stretches[0];
  const last = reading.stretches[reading.stretches.length - 1];
  if (!first || !last) return null;
  const { onSiteSeconds, drivingSeconds, stopSeconds, generalSeconds, stops } = reading.totals;
  const kinds = (
    [
      ['ONSITE', onSiteSeconds, null],
      ['DRIVING', drivingSeconds, null],
      ['STOP', stopSeconds, stops],
      ['GENERAL', generalSeconds, null],
    ] as const
  ).map(([kind, seconds, count]) => ({ kind, count, minutes: shownMinutes(seconds) }));
  const had = kinds.filter((each) => each.minutes > 0);
  const total = had.reduce((sum, each) => sum + each.minutes, 0);
  const setOff = reading.firstFixAt ? Date.parse(reading.firstFixAt) : Number.NaN;
  const beforeFirst = Number.isFinite(setOff) ? (Date.parse(first.startedAt) - setOff) / 1000 : 0;
  /**
   * On a day still going, the time since they left the last property: positions
   * after the reading's last stay. The timesheet counts a drive once it ends at
   * a property, so it is not in the four yet -- and "Driving –" beside "Live ·
   * driving" read as a mistake (production, 2026-12-10). It is said, not
   * counted, as the time before the first job is.
   */
  const lastFix = live && reading.lastFixAt ? Date.parse(reading.lastFixAt) : Number.NaN;
  const sinceLast = Number.isFinite(lastFix) ? (lastFix - Date.parse(last.endedAt)) / 1000 : 0;
  const away = sinceLast >= 60;
  const leftPlace = reading.places.find((place) => place.id === last.placeId)?.name ?? 'the last property';

  return (
    <div className="space-y-2.5">
      <div>
        <div aria-hidden className="bg-muted flex h-2.5 overflow-hidden rounded-full">
          {dayBar(reading).map((part) => (
            <span className={KIND[part.kind].swatch} key={part.key} style={{ width: `${part.share * 100}%` }} />
          ))}
        </div>
        <div className="text-muted-foreground mt-1 flex justify-between gap-2 text-[11px] tabular-nums">
          <span>{time(first.startedAt)}, first job</span>
          <span>
            {minutesText(Math.max(1, total))}
            {live && !away ? ' so far' : ''}
          </span>
          <span>{live && !away ? 'now' : time(last.endedAt)}</span>
        </div>
      </div>

      <dl className="grid grid-cols-2 gap-x-3 gap-y-2.5">
        {kinds.map(({ kind, count, minutes }) => (
          <div className="min-w-0" key={kind}>
            <dt className={`${SECTION_LABEL} flex items-center gap-1.5 whitespace-nowrap`}>
              <span aria-hidden className={cn('size-2 shrink-0 rounded-[2px]', KIND[kind].swatch)} />
              {KIND[kind].label}
              {count !== null ? ` · ${count}` : ''}
            </dt>
            <dd className="font-mono text-sm font-medium tabular-nums">{minutes > 0 ? minutesText(minutes) : '–'}</dd>
            <dd className="text-muted-foreground text-[11px] leading-snug">{KIND[kind].caption}</dd>
          </div>
        ))}
      </dl>

      {had.length > 1 || beforeFirst >= 60 || away ? (
        <p className="text-muted-foreground text-xs leading-relaxed">
          {/* Only the kinds the day had: one alone needs no sum. */}
          {[
            had.length > 1
              ? `${had.length === 4 ? 'The four add' : 'They add'} up to the day: ${had
                  .map((each) => minutesText(each.minutes))
                  .join(' + ')} = ${minutesText(total)}.`
              : null,
            beforeFirst >= 60
              ? `Set off ${time(reading.firstFixAt)}; the ${dayDuration(beforeFirst)} to the first job is not counted, as on the timesheet.`
              : null,
            away
              ? `Left ${leftPlace} at ${time(last.endedAt)}; the ${dayDuration(sinceLast)} since counts when they reach the next property, as on the timesheet.`
              : null,
          ]
            .filter(Boolean)
            .join(' ')}
        </p>
      ) : null}
    </div>
  );
}

/** "JOBBER": a visit on their day in Jobber that is not one of their stops here. */
function JobberTag() {
  return (
    <span className="border-border text-muted-foreground ml-1.5 rounded border px-1 py-px align-middle font-mono text-[9.5px] font-semibold tracking-wide">
      JOBBER
    </span>
  );
}

function Mark({ kind }: { kind: 'DONE' | 'HERE' | 'PLAIN' }) {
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
  return <span aria-hidden className="border-border mt-0.5 block size-5 shrink-0 rounded-full border" />;
}

/** How long before handing a visit in counts as late enough to mention. */
const HANDED_IN_LATE_SECONDS = 10 * 60;

/**
 * The day so far, in order: what `readDay` made of the reading.
 *
 * A card is a property, clickable to show it on the map; a row between two is
 * the drive, a silence and any stops, each a chip, and each stop a button that
 * opens it on the map.
 */
export function DayReadingList({
  items,
  reading,
  here,
  live,
  now,
  name,
  untimedInspectionIds,
  selectedStopBuildingId,
  onSelectStop,
  onShowStop,
  onLocateFromStop,
}: {
  items: DayItem[];
  reading: DayReading;
  /** The last card is where they are now. */
  here: boolean;
  live: boolean;
  now: number;
  /** Their first name. */
  name: string;
  /** The day's visits at a property with no location on file. */
  untimedInspectionIds: ReadonlySet<string>;
  selectedStopBuildingId: string | null;
  onSelectStop?: (buildingId: string | null) => void;
  onShowStop?: (stretch: DayStretch) => void;
  /** Absent for somebody who may not change a property. */
  onLocateFromStop?: (stop: AssignedStop, segmentId: string) => Promise<void>;
}) {
  const places = new Map(reading.places.map((place) => [place.id, place]));
  const lastCardAt = new Map<string, string>();
  for (const item of items) if (item.type === 'visit') lastCardAt.set(item.placeId, item.key);
  // The stop a visit with no location was probably done at: offered as its place.
  const doneAt = new Map<string, AssignedStop>();
  for (const item of items)
    if (item.type === 'untimed' && untimedInspectionIds.has(item.stop.inspectionId)) {
      const stretch = stopItWasDoneAt(item.stop, reading);
      if (stretch?.stop?.id) doneAt.set(stretch.stop.id, item.stop);
    }
  const lastItem = items[items.length - 1];

  return (
    <>
      {items.map((item) =>
        item.type === 'visit' ? (
          <VisitCard
            here={here && item === lastItem}
            item={item}
            key={item.key}
            last={lastCardAt.get(item.placeId) === item.key}
            live={live}
            now={now}
            onSelectStop={onSelectStop}
            selected={item.placeId === selectedStopBuildingId}
          />
        ) : item.type === 'between' ? (
          <BetweenRow
            doneAt={doneAt}
            item={item}
            key={item.key}
            name={name}
            onLocateFromStop={onLocateFromStop}
            onShowStop={onShowStop}
            places={places}
          />
        ) : (
          <UntimedCard item={item} key={item.key} noLocation={untimedInspectionIds.has(item.stop.inspectionId)} />
        ),
      )}
    </>
  );
}

function VisitCard({
  item,
  here,
  last,
  live,
  now,
  selected,
  onSelectStop,
}: {
  item: DayVisitItem;
  here: boolean;
  /** The last card at this property today: where handing in late is said. */
  last: boolean;
  live: boolean;
  now: number;
  selected: boolean;
  onSelectStop?: (buildingId: string | null) => void;
}) {
  const place = item.place;
  const jobber = place?.jobber ?? [];
  const onlyJobber = !item.stops.length && jobber.length > 0;
  const finished =
    item.stops.length > 0
      ? item.stops.every((stop) => Boolean(stop.finishedAt))
      : jobber.length > 0 && jobber.every((visit) => visit.completed);
  const soFar = here ? Math.max(item.seconds, (now - Date.parse(item.startedAt)) / 1000) : item.seconds;
  const lines: string[] = [];

  // The app's own times beside the positions', on the first card at the property.
  const started = item.stops.find((stop) => stop.startedAt);
  if (!item.returned) {
    if (started?.startedAt && started.submittedAt) {
      const appSeconds = (Date.parse(started.submittedAt) - Date.parse(started.startedAt)) / 1000;
      lines.push(
        appSeconds < item.seconds / 2 && item.seconds - appSeconds >= 10 * 60
          ? `the app says ${dayDuration(appSeconds)}: Start ${time(started.startedAt)}, Submit ${time(started.submittedAt)}`
          : `the app: ${time(started.startedAt)} to ${time(started.submittedAt)}`,
      );
    } else if (started?.startedAt) lines.push(`Start in the app ${time(started.startedAt)}`);
    else if (finished && item.stops.length) lines.push('not started in the app');
  }
  if (last && started?.submittedAt) {
    const late = (Date.parse(started.submittedAt) - Date.parse(item.endedAt)) / 1000;
    if (late >= HANDED_IN_LATE_SECONDS)
      lines.push(`handed in at ${time(started.submittedAt)}, ${dayDuration(late)} after leaving`);
  }

  const Row = onSelectStop ? 'button' : 'span';
  return (
    <li className="flex gap-2.5 py-2">
      <Mark kind={here ? 'HERE' : finished ? 'DONE' : 'PLAIN'} />
      <Row
        {...(onSelectStop
          ? {
              'aria-pressed': selected,
              onClick: () => onSelectStop(selected ? null : item.placeId),
              type: 'button' as const,
            }
          : {})}
        className={cn(
          'min-w-0 flex-1 text-left',
          onSelectStop &&
            'hover:text-foreground focus-visible:ring-ring cursor-pointer rounded-sm outline-none focus-visible:ring-2',
        )}
      >
        <span
          className={cn(
            'block text-[13px] leading-snug font-semibold break-words',
            finished && !here && 'text-muted-foreground',
            selected && 'underline underline-offset-2',
          )}
        >
          {place?.name ?? item.stops[0]?.propertyName ?? 'A property'}
          {onlyJobber ? <JobberTag /> : null}
          {here ? (
            <span className="text-map-technician ml-1.5 text-[10px] font-bold tracking-wider">HERE NOW</span>
          ) : null}
        </span>
        <span className="text-muted-foreground mt-0.5 block text-xs leading-snug">
          {[
            ...item.stops.map((stop) => `${typeTitle(stop.inspectionType)} · ${statusLabel(stop.status)}`),
            ...jobber.map(
              (visit) =>
                `${visit.title ?? 'Jobber visit'}${visit.jobNumber ? ` · #${visit.jobNumber}` : ''} · ${
                  visit.completed ? 'done in Jobber' : 'open in Jobber'
                }`,
            ),
          ].join(' · ') || 'No visit booked'}
        </span>
        <span className="mt-0.5 block text-xs leading-snug tabular-nums">
          {here
            ? item.returned
              ? `Back at ${time(item.startedAt)} · ${dayDuration(soFar)} so far, ${dayDuration(
                  item.placeSeconds - item.seconds + soFar,
                )} there today`
              : `Arrived ${time(item.startedAt)} · ${dayDuration(soFar)} so far`
            : `${dayDuration(item.seconds)} on site`}
          {lines.length ? <span className="text-muted-foreground"> · {lines.join(' · ')}</span> : null}
        </span>
      </Row>
      <span className="text-muted-foreground shrink-0 text-right text-xs leading-snug tabular-nums">
        <span className="block">{time(item.startedAt)}</span>
        <span className="block">to {here && live ? 'now' : time(item.endedAt)}</span>
      </span>
    </li>
  );
}

function BetweenRow({
  item,
  places,
  name,
  doneAt,
  onShowStop,
  onLocateFromStop,
}: {
  item: DayBetweenItem;
  places: ReadonlyMap<string, DayReadingPlace>;
  name: string;
  doneAt: ReadonlyMap<string, AssignedStop>;
  onShowStop?: (stretch: DayStretch) => void;
  onLocateFromStop?: (stop: AssignedStop, segmentId: string) => Promise<void>;
}) {
  const from = item.fromPlaceId ? (places.get(item.fromPlaceId) ?? null) : null;
  const silence = unknownSilence(item.pieces);
  const stops = item.pieces.filter((piece) => piece.kind === 'STOP');

  return (
    <li className="border-border/60 my-0.5 ml-[9px] border-l-2 border-dashed py-1.5 pl-[18px]">
      <div className="flex items-baseline justify-between gap-2">
        <span className={SECTION_LABEL}>{item.away ? 'Away' : 'Between jobs'}</span>
        <span className="text-muted-foreground text-[11px] tabular-nums">
          {time(item.startedAt)} to {time(item.endedAt)}
        </span>
      </div>
      <ul className="mt-1 flex flex-wrap gap-1">
        {item.pieces.map((piece) => (
          <li
            className="bg-muted/70 inline-flex items-center gap-1.5 rounded px-1.5 py-0.5 text-[11px] tabular-nums"
            key={piece.startedAt}
          >
            <span aria-hidden className={cn('size-2 shrink-0 rounded-[2px]', KIND[piece.kind].swatch)} />
            {piece.kind === 'DRIVING'
              ? `Drove ${dayDuration(piece.seconds)}${
                  piece.distanceMeters !== null && piece.distanceMeters >= 100
                    ? ` · ${formatDistance(piece.distanceMeters)}`
                    : ''
                }`
              : piece.kind === 'GENERAL'
                ? `Phone silent ${dayDuration(piece.seconds)}`
                : `Stop ${dayDuration(piece.seconds)}${stopWords(piece.stop) ? ` · ${stopWords(piece.stop)}` : ''}`}
          </li>
        ))}
      </ul>
      {silence ? (
        <p className="text-muted-foreground mt-1 text-xs leading-snug">
          Silent {dayDuration(silence.seconds)} and {formatDistance(silence.distanceMeters)} apart: where{' '}
          {name} was is not known.
        </p>
      ) : null}
      {stops.map((piece) => {
        const title = stopTitle({ place: placeOf(piece.stop) });
        const away = stopDistanceFrom(piece, from);
        const done = piece.stop?.id ? doneAt.get(piece.stop.id) : undefined;
        return (
          <div className="mt-1.5" key={`stop:${piece.startedAt}`}>
            <button
              className="hover:bg-muted focus-visible:ring-ring flex w-full items-start gap-2 rounded-md border px-2 py-1.5 text-left outline-none focus-visible:ring-2 disabled:cursor-default"
              disabled={!onShowStop || !piece.stop?.id}
              onClick={() => onShowStop?.(piece)}
              type="button"
            >
              {/* The stop's colour on the map, which is the same in light and dark. */}
              <StoreIcon aria-hidden className="mt-0.5 size-3.5 shrink-0" style={{ color: TRAIL_KIND_COLOR.STOP }} />
              <span className="min-w-0">
                <span className="block text-xs leading-snug font-semibold">
                  {title} · {time(piece.startedAt)} to {time(piece.endedAt)}
                </span>
                <span className="text-muted-foreground block text-[11px] leading-snug">
                  {[
                    away !== null && from ? `${formatDistance(away)} from ${from.name}` : null,
                    onShowStop && piece.stop?.id ? 'shows it on the map' : null,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
              </span>
            </button>
            {done ? <StopWasThePlace name={name} onLocate={onLocateFromStop} piece={piece} stop={done} /> : null}
          </div>
        );
      })}
    </li>
  );
}

/**
 * A visit marked done while they stood still at a stop, at a property with no
 * location on file: the stop is probably the property, and somebody who may
 * change a property can make it so.
 */
function StopWasThePlace({
  piece,
  stop,
  name,
  onLocate,
}: {
  piece: DayStretch;
  stop: AssignedStop;
  name: string;
  onLocate?: (stop: AssignedStop, segmentId: string) => Promise<void>;
}) {
  return (
    <div className="border-l-warning mt-1 border-l-2 py-0.5 pl-2 text-xs leading-relaxed">
      <p>
        <span className="font-medium">Probably {stop.propertyName}.</span> {name} stood here {time(piece.startedAt)}{' '}
        to {time(piece.endedAt)}, and {stop.propertyName} was marked done at {time(stop.finishedAt)}. Its property
        has no location on file, so the day could not count it as on site.
      </p>
      {onLocate && stop.buildingId && piece.stop?.id ? (
        <Button
          className="mt-1.5 h-7 text-xs"
          onClick={() => void onLocate(stop, piece.stop!.id!)}
          size="sm"
          type="button"
          variant="outline"
        >
          Use this stop as {stop.propertyName}’s location
        </Button>
      ) : null}
    </div>
  );
}

function UntimedCard({ item, noLocation }: { item: DayUntimedItem; noLocation: boolean }) {
  return (
    <li className="flex gap-2.5 py-2">
      <Mark kind="DONE" />
      <span className="min-w-0 flex-1">
        <span className="text-muted-foreground block text-[13px] leading-snug font-semibold break-words">
          {item.stop.propertyName}
        </span>
        <span className="text-muted-foreground mt-0.5 block text-xs leading-snug">
          {typeTitle(item.stop.inspectionType)} · {statusLabel(item.stop.status)}
        </span>
        <span className="text-muted-foreground mt-0.5 block text-xs leading-snug">
          {noLocation || !item.stop.buildingId ? 'no location on file, not timed' : 'not seen there by GPS, not timed'}
          {item.at ? ` · Done ${time(item.at)}` : ''}
        </span>
      </span>
    </li>
  );
}
