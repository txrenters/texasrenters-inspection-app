import type {
  AssignedStop,
  JobberOnlyStop,
  RemainderProjection,
  TechnicianDayTimeline,
  TechnicianRoute,
} from '@texasrenters/shared';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import type { Motion } from '@/lib/technician-motion';
import { rowStatus, type RowStatus } from '@/lib/technician-status';

import { TechnicianDayPanel } from './technician-day-panel';
import type { RosterEntry } from './technician-roster';

/**
 * One technician's day, and what the panel is allowed to claim about it.
 *
 * The first bug these exist for: the planner correctly refused to route a
 * technician whose position was off the road network, and the panel printed
 * the refusal *and* "1 min driving - 0.0 km - suggested order" directly beneath
 * it, with the stop numbered. Two contradictory statements, one of them
 * invented. The cause was reading `route.stops` as "a route exists". Stops are
 * the day's work and are returned whether or not anything was planned.
 *
 * The second (2026-12-08): the one technician "online" had a phone that allows
 * no location, and the page had nowhere that said so -- no marker, no panel
 * under the map, and a reason in a tooltip. The office read it as the arrow,
 * the speed and the heading having been removed.
 */

// Tuesday 2026-12-08, 3:27 PM in Texas.
const NOW = Date.parse('2026-12-08T21:27:00.000Z');
const ago = (ms: number) => new Date(NOW - ms).toISOString();
const MINUTE = 60_000;

const STOP: AssignedStop = {
  inspectionId: 'inspection-1',
  buildingId: 'building-1',
  propertyName: '10458 Example Ln',
  inspectionType: 'MOVE_IN',
  status: 'SCHEDULED',
  finishedAt: null,
};

const SECOND_STOP: AssignedStop = {
  inspectionId: 'inspection-2',
  buildingId: 'building-2',
  propertyName: '10276 Sample Green Ct',
  inspectionType: 'MOVE_OUT',
  status: 'SCHEDULED',
  finishedAt: null,
};

/** A day's projection with nothing in it but what a test sets. */
const projection = (over: Partial<RemainderProjection> = {}): RemainderProjection => ({
  projectedFinishAt: null,
  remainingSeconds: 0,
  stopsRemaining: 0,
  perVisitSeconds: 40 * 60,
  basis: 'ESTIMATED',
  current: null,
  arrivals: [],
  ...over,
});

/** A day's timeline around a projection, with nothing else in it but what a test sets. */
const timelineOf = (
  projectionValue: RemainderProjection,
  over: Partial<TechnicianDayTimeline> = {},
): TechnicianDayTimeline => ({
  technicianId: 'tech-1',
  segments: [],
  totals: { onSiteSeconds: 0, travellingSeconds: 0, shiftSeconds: 0, visits: 0 },
  projection: projectionValue,
  stops: [],
  untimedInspectionIds: [],
  reading: null,
  ...over,
});

const entryOf = (stops: AssignedStop[], over: Partial<RosterEntry> = {}): RosterEntry => ({
  technicianId: 'tech-1',
  displayName: 'Ernie Saavedra',
  stops,
  position: {
    technicianId: 'tech-1',
    latitude: 29.9,
    longitude: -95.5,
    recordedAt: ago(8_000),
  } as RosterEntry['position'],
  ...over,
});

type PanelProps = Parameters<typeof TechnicianDayPanel>[0];
/** The panel for a day, with the status the page would hand it unless a test says otherwise. */
function day(
  stops: AssignedStop[],
  over: Partial<PanelProps> & { entryOver?: Partial<RosterEntry>; motion?: Motion | null; status?: RowStatus } = {},
) {
  const { entryOver, ...props } = over;
  const entry = entryOf(stops, entryOver);
  return render(
    <TechnicianDayPanel
      dateLabel="Dec 8, 2026"
      entry={entry}
      now={NOW}
      onBack={() => {}}
      status={over.status ?? rowStatus(entry, over.motion ?? null, NOW)}
      {...props}
    />,
  );
}

/**
 * Exactly what the planner returns when it refuses.
 *
 * `stops` is **populated** and `legs` is empty. That pairing is the whole point
 * of the fixture: the planner hands back the day's work even when it will not
 * order it, so a fixture with `stops: []` would pass against the broken code
 * and prove nothing.
 */
const REFUSED: TechnicianRoute = {
  technicianId: 'tech-1',
  origin: { latitude: 8.48164, longitude: 123.806345, recordedAt: new Date(NOW).toISOString() },
  originKind: 'LIVE',
  stops: [
    {
      inspectionId: 'inspection-1',
      propertyId: 'building-1',
      propertyName: '10458 Example Ln',
      addressLine1: '10458 Example Ln',
      city: 'Houston',
      latitude: 29.945084,
      longitude: -95.558155,
    },
  ],
  legs: [],
  totalDistanceMeters: 0,
  totalDurationSeconds: 0,
  unroutable: [],
  geometry: [],
  history: { stops: [], geometry: [] },
  originOutsideServiceArea: true,
  airTravel: null,
  source: null,
};

const PLANNED: TechnicianRoute = {
  technicianId: 'tech-1',
  origin: { latitude: 29.75, longitude: -95.37, recordedAt: new Date(NOW).toISOString() },
  originKind: 'LIVE',
  stops: [
    {
      inspectionId: 'inspection-2',
      propertyId: 'building-2',
      propertyName: '10276 Sample Green Ct',
      addressLine1: '10276 Sample Green Ct',
      city: 'Houston',
      latitude: 29.852577,
      longitude: -95.184771,
    },
    {
      inspectionId: 'inspection-1',
      propertyId: 'building-1',
      propertyName: '10458 Example Ln',
      addressLine1: '10458 Example Ln',
      city: 'Houston',
      latitude: 29.945084,
      longitude: -95.558155,
    },
  ],
  legs: [
    { fromStopId: null, toStopId: 'inspection-2', distanceMeters: 20000, durationSeconds: 1200 },
    { fromStopId: 'inspection-2', toStopId: 'inspection-1', distanceMeters: 46068, durationSeconds: 2471 },
  ],
  totalDistanceMeters: 66068,
  totalDurationSeconds: 3671,
  unroutable: [],
  geometry: [[29.75, -95.37]],
  history: { stops: [], geometry: [] },
  originOutsideServiceArea: false,
  airTravel: null,
  // The free-flow fallback: the one kind of route the caveat is true of.
  source: 'OSRM_FREE_FLOW',
};

describe('a route the planner refused', () => {
  it('says why, and claims nothing else', () => {
    day([STOP], { route: REFUSED });

    expect(screen.getByText(/no suggested order/i)).toBeInTheDocument();

    // The things that must not appear beside it. Each of these rendered in the
    // broken version, because each was gated on `stops.length`.
    expect(screen.queryByText(/suggested order$/)).not.toBeInTheDocument();
    expect(screen.queryByText(/estimated from speed limits/i)).not.toBeInTheDocument();

    // The work is still listed -- refusing to order a day is not refusing to
    // show it.
    expect(screen.getByText('10458 Example Ln')).toBeInTheDocument();
  });

  it('does not number stops it has not put in an order', () => {
    day([STOP, SECOND_STOP], { route: REFUSED });

    // A numeral beside a stop reads as a position in a recommended sequence.
    // With nothing planned there is no sequence, so there must be no numeral.
    expect(screen.queryByText('1')).not.toBeInTheDocument();
    expect(screen.queryByText('2')).not.toBeInTheDocument();
  });

  it('never shows a refusal and a drive time together', () => {
    // The specific contradiction from the screenshot: a zero total formatted
    // as "1 min", because `formatDuration` floors at one minute.
    const { container } = day([STOP], { route: REFUSED });

    const text = container.textContent ?? '';
    expect(text).toMatch(/no suggested order/i);
    expect(text).not.toMatch(/1 min/);
    expect(text).not.toMatch(/0\.0 km/);
    expect(text).not.toMatch(/min drive/);
  });
});

describe('a route the planner produced', () => {
  /** Production, 2026-12-10: "1 min driving · 0.0 km" for a technician standing at the one stop left. */
  it('says there is no driving left when what is still to do is where they are', () => {
    const { container } = day([STOP], {
      // Routed, from where they stand to the one stop left: one leg, no length.
      route: {
        ...PLANNED,
        stops: [PLANNED.stops[1]!],
        legs: [{ fromStopId: null, toStopId: 'inspection-1', distanceMeters: 0, durationSeconds: 0 }],
        totalDistanceMeters: 0,
        totalDurationSeconds: 0,
      },
    });

    const text = container.textContent ?? '';
    expect(text).toMatch(/No driving left: what is still to do in this app is where they are\./);
    expect(text).not.toMatch(/0\.0 km/);
    expect(text).not.toMatch(/1 min driving/);
  });

  it('shows the order, the total and the estimate caveat', () => {
    const { container } = day([STOP, SECOND_STOP], { route: PLANNED });

    const text = container.textContent ?? '';
    expect(text).toMatch(/1 hr 1 min driving/);
    expect(text).toMatch(/suggested order from their live position/);
    expect(text).toMatch(/estimated from speed limits/i);
    expect(text).not.toMatch(/no suggested order/i);
  });

  it('lists the stops in the order the route recommends, numbered, not alphabetically', () => {
    // The day is given Example Ln first; the route puts Sample first. The
    // panel must follow the route, or the numerals label the wrong properties.
    const { container } = day([STOP, SECOND_STOP], { route: PLANNED });

    const text = container.textContent ?? '';
    expect(text.indexOf('Sample')).toBeLessThan(text.indexOf('Example Ln'));
    expect(screen.getByText('1')).toBeInTheDocument();
    expect(screen.getByText('2')).toBeInTheDocument();
  });

  it('keeps a finished stop on the timeline, first, with when it was done and how long it took', () => {
    const DONE: AssignedStop = {
      inspectionId: 'inspection-done',
      buildingId: 'building-done',
      propertyName: '3851 Placeholder Oak Drive',
      inspectionType: 'OCCUPIED',
      status: 'TECHNICIAN_SUBMITTED',
      // 17:40 UTC is 11:40 AM in Texas in December.
      finishedAt: '2026-12-08T17:40:00.000Z',
    };
    const { container } = day([DONE, STOP, SECOND_STOP], {
      route: PLANNED,
      timeline: timelineOf(projection(), {
        totals: { onSiteSeconds: 42 * 60, travellingSeconds: 12 * 60, shiftSeconds: 54 * 60, visits: 1 },
        stops: [
          {
            buildingId: 'building-done',
            propertyName: '3851 Placeholder Oak Drive',
            inspectionIds: ['inspection-done'],
            onSiteSeconds: 42 * 60,
            driveToSeconds: 12 * 60,
          },
        ],
      }),
    });

    const text = container.textContent ?? '';
    expect(text).toMatch(/Done11:40 AM/);
    expect(text).toMatch(/42 min on site/);
    expect(text).toMatch(/12 min drive to it/);
    // Handed in with no Start pressed: said, so the missing times are no mystery.
    expect(text).toMatch(/not started in the app/);
    // The day's count, of everything on it.
    expect(text).toMatch(/1 of 3Done/);
    // Listed first, before anything still to do.
    expect(text.indexOf('Placeholder Oak')).toBeLessThan(text.indexOf('Sample'));
  });

  it('shows each visit as the app recorded it: Start to Submit, and the time between', () => {
    // 15:55Z is 9:55 AM in Texas in December. The trail would have estimated
    // these; the office asked for the inspections' own times.
    const OAK: AssignedStop = {
      inspectionId: 'inspection-oak',
      buildingId: 'building-oak',
      propertyName: '4371 Pretend Oaks',
      inspectionType: 'OCCUPIED',
      status: 'TECHNICIAN_SUBMITTED',
      finishedAt: '2026-12-08T16:24:00.000Z',
      startedAt: '2026-12-08T15:55:00.000Z',
      submittedAt: '2026-12-08T16:24:00.000Z',
    };
    const TESTVILLE: AssignedStop = {
      ...OAK,
      inspectionId: 'inspection-testville',
      buildingId: 'building-testville',
      propertyName: '1187 testville',
      finishedAt: '2026-12-08T16:42:00.000Z',
      startedAt: '2026-12-08T16:32:00.000Z',
      submittedAt: '2026-12-08T16:42:00.000Z',
    };
    const { container } = day([OAK, TESTVILLE, STOP], { route: PLANNED, timeline: timelineOf(projection()) });

    const text = container.textContent ?? '';
    expect(text).toMatch(/9:55 AMto 10:24 AM/);
    expect(text).toMatch(/29 min on site/);
    expect(text).toMatch(/8 min after 4371 Pretend Oaks/);
    // The four figures: two of three done, 39 minutes on site.
    expect(text).toMatch(/2 of 3Done/);
    expect(text).toMatch(/39 minOn site/);
    expect(text).toMatch(/Start to Submit in the app/);
    expect(text).toMatch(/Texas time/);
  });

  it('calls the time between visits what it is when no GPS measured a drive', () => {
    const OAK: AssignedStop = {
      ...STOP,
      inspectionId: 'inspection-oak',
      propertyName: '4371 Pretend Oaks',
      status: 'TECHNICIAN_SUBMITTED',
      finishedAt: '2026-12-08T16:24:00.000Z',
      startedAt: '2026-12-08T15:55:00.000Z',
      submittedAt: '2026-12-08T16:24:00.000Z',
    };
    const NEXT: AssignedStop = {
      ...OAK,
      inspectionId: 'inspection-next',
      buildingId: 'building-next',
      propertyName: '1187 testville',
      finishedAt: '2026-12-08T16:42:00.000Z',
      startedAt: '2026-12-08T16:32:00.000Z',
      submittedAt: '2026-12-08T16:42:00.000Z',
    };
    const { container } = day([OAK, NEXT], { timeline: timelineOf(projection()) });

    const text = container.textContent ?? '';
    // Not "Driving": nothing measured a drive.
    expect(text).toMatch(/8 minBetween visits/);
    expect(text).not.toMatch(/minDriving/);
    expect(text).toMatch(/so driving is not measured/);
  });

  it('calls it driving when the trail measured the day', () => {
    const { container } = day([STOP], {
      timeline: timelineOf(projection(), {
        totals: { onSiteSeconds: 3 * 3600, travellingSeconds: 3600, shiftSeconds: 4 * 3600, visits: 3 },
      }),
    });

    const text = container.textContent ?? '';
    // Short, for four figures in one row: "1 hr 30 min" ran under its neighbour.
    expect(text).toMatch(/1 h 00Driving/);
    expect(text).toMatch(/3 h 00On site/);
    expect(text).not.toMatch(/Between visits/);
    // A rounding-sized gap is not nagged about.
    expect(text).not.toMatch(/unaccounted/i);
  });

  it('surfaces time the trail could not account for', () => {
    // On-site plus driving need not equal the shift. Folding the difference
    // into either bucket would make every figure here quietly untrue.
    day([STOP], {
      timeline: timelineOf(projection(), {
        totals: { onSiteSeconds: 3600, travellingSeconds: 1800, shiftSeconds: 4 * 3600, visits: 1 },
      }),
    });

    expect(screen.getByText(/unaccounted/i)).toBeInTheDocument();
  });

  it('says which stops could not be timed at all', () => {
    day([STOP], { timeline: timelineOf(projection(), { untimedInspectionIds: ['a', 'b'] }) });

    expect(screen.getByText(/2 stops could not be timed/i)).toBeInTheDocument();
  });

  it('marks the next stop, and says where the technician is', () => {
    day([STOP, SECOND_STOP], {
      route: PLANNED,
      timeline: timelineOf(
        projection({
          current: {
            placeId: 'building-2',
            inspectionIds: ['inspection-2'],
            arrivedAt: '2026-12-08T20:38:00.000Z',
            onSiteSeconds: 29 * 60,
            remainingSeconds: 11 * 60,
          },
        }),
      ),
    });

    // At the first stop in the route, so the second is next.
    expect(screen.getByText('HERE NOW')).toBeInTheDocument();
    expect(screen.getByText('NEXT')).toBeInTheDocument();
    expect(screen.getByText('At 10276 Sample Green Ct.')).toBeInTheDocument();
  });

  it('shows how long they have been at the stop under way, not a drive to it', () => {
    /**
     * The live map, 14 September: the stop Moses was twenty-nine minutes into
     * showed a drive and an arrival time, as though he had yet to get there.
     */
    const { container } = day([STOP, SECOND_STOP], {
      route: PLANNED,
      timeline: timelineOf(
        projection({
          current: {
            placeId: 'building-2',
            inspectionIds: ['inspection-2'],
            arrivedAt: '2026-12-08T20:58:00.000Z',
            onSiteSeconds: 29 * 60,
            remainingSeconds: 11 * 60,
          },
        }),
      ),
    });

    const text = container.textContent ?? '';
    expect(text).toMatch(/29 min on site so far/);
    expect(text).toMatch(/Arrived2:58 PM/);
    // Not the twenty minutes of driving the route drew to it.
    expect(text).not.toMatch(/20 min drive/);
  });

  it('gives a stop ahead its drive from where they are and its arrival in Texas time', () => {
    const { container } = day([STOP, SECOND_STOP], {
      route: PLANNED,
      timeline: timelineOf(
        projection({
          arrivals: [{ inspectionId: 'inspection-2', arriveAt: '2026-12-08T21:36:00.000Z', driveSeconds: 540 }],
        }),
      ),
    });

    // 21:36 UTC is 3:36 PM in Texas in December, whatever zone this runs in.
    // Nine minutes from where they are now, not the twenty the line was drawn with.
    expect(container.textContent).toMatch(/9 min drive3:36 PM/);
  });

  it('says the times include traffic when Google drew the route', () => {
    // The caveat sat under every route, including every one Google had timed
    // against traffic -- which in production was all of them.
    const { container } = day([STOP, SECOND_STOP], { route: { ...PLANNED, source: 'GOOGLE_TRAFFIC' } });

    const text = container.textContent ?? '';
    expect(text).toMatch(/drive times include traffic/i);
    expect(text).not.toMatch(/speed limits/i);
    expect(text).not.toMatch(/without traffic/i);
  });

  it('says nothing about the times when it cannot tell which router drew them', () => {
    const { container } = day([STOP, SECOND_STOP], { route: { ...PLANNED, source: null } });

    expect(container.textContent).not.toMatch(/traffic/i);
  });
});

describe('the finish', () => {
  const ahead = (finishAt: string, over: Partial<RemainderProjection> = {}) =>
    timelineOf(projection({ projectedFinishAt: finishAt, stopsRemaining: 5, ...over }));

  it('gives the projected finish in Texas time, wherever it is read', () => {
    // 23:19 UTC is 5:19 PM in Texas in December.
    const { container } = day([STOP], { timeline: ahead('2026-12-08T23:19:00.000Z') });

    expect(container.textContent).toMatch(/5:19 PMFinish, est\./);
    expect(container.textContent).not.toMatch(/after office hours/);
  });

  it('says so when the day runs past six, and why', () => {
    const jobber: JobberOnlyStop = {
      jobberVisitId: 'visit-door',
      inspectionId: null,
      buildingId: 'building-9',
      propertyName: '19722 Example Ridge Ct',
      title: 'Door repair',
      jobNumber: null,
      completed: false,
      why: 'Not an inspection, so not in the app',
    };
    // 02:09 UTC the next day is 8:09 PM in Texas.
    day([STOP], { entryOver: { jobberOnly: [jobber] }, timeline: ahead('2026-12-09T02:09:00.000Z') });

    const warning = screen.getByText(/Finish is after office hours/).parentElement!;
    expect(warning.textContent).toMatch(/5 visits left at 40 min each/);
    // The Jobber visit has no place in the order, so its time is not in the estimate.
    expect(warning.textContent).toMatch(/The Jobber visit below has no place in the order, so it is not in this time/);
  });

  it('says whether the visit length was measured or assumed', () => {
    const arrivals = [{ inspectionId: 'inspection-1', arriveAt: '2026-12-08T21:36:00.000Z', driveSeconds: 540 }];
    const measured = day([STOP], {
      route: PLANNED,
      timeline: ahead('2026-12-08T23:19:00.000Z', { arrivals, basis: 'MEASURED' }),
    });
    expect(measured.container.textContent).toMatch(/Arrivals use 40 min a visit, measured today/);
    measured.unmount();

    const assumed = day([STOP], { route: PLANNED, timeline: ahead('2026-12-08T23:19:00.000Z', { arrivals }) });
    expect(assumed.container.textContent).toMatch(/Arrivals assume 40 min a visit/);
    expect(assumed.container.textContent).not.toMatch(/measured today/);
  });

  it('gives no finish time for a day that is not under way', () => {
    // Everything in a projection counts from now, so for another day a finish
    // would be this afternoon's clock pinned to it.
    const { container } = day([STOP], { live: false, timeline: ahead('2026-12-08T23:19:00.000Z') });

    expect(container.textContent).not.toMatch(/5:19 PM/);
  });
});

/**
 * Taking the map to one stop.
 *
 * The panel listed the day as plain text, so a dispatcher reading one stop's
 * address had no way to find it among five hundred and forty-eight property
 * pins. Selecting a stop moves the map to it -- while leaving the technician
 * selected, which is what keeps their round on the map and their route drawn.
 */
describe('choosing a stop', () => {
  it('reports the building, so the map can move to it', () => {
    const onSelectStop = vi.fn();
    day([STOP], { onSelectStop });

    fireEvent.click(screen.getByRole('button', { name: /10458 Example Ln/ }));
    expect(onSelectStop).toHaveBeenCalledWith('building-1');
  });

  it('clears the focus when the shown stop is chosen again', () => {
    // The way out is the same control as the way in.
    const onSelectStop = vi.fn();
    day([STOP], { onSelectStop, selectedStopBuildingId: 'building-1' });

    fireEvent.click(screen.getByRole('button', { name: /10458 Example Ln/ }));
    expect(onSelectStop).toHaveBeenCalledWith(null);
  });

  it('leaves a stop with no building unpressable', () => {
    // It says "not on the map" already. Making it look like a control and then
    // doing nothing is worse than leaving it plain.
    day([{ ...STOP, buildingId: null }], { onSelectStop: vi.fn() });

    expect(screen.queryByRole('button', { name: /10458 Example Ln/ })).toBeNull();
    expect(screen.getByText(/not on the map/)).toBeTruthy();
  });

  it('still lists the stops when no handler is supplied, each with its type and status', () => {
    day([STOP]);

    expect(screen.getByText('10458 Example Ln')).toBeTruthy();
    // In the navigation's words, and the status badges' (console-development).
    expect(screen.getByText('Move-in')).toBeTruthy();
    expect(screen.getByText(/· Scheduled/)).toBeTruthy();
  });

  it('says a day with nothing on it has nothing on it', () => {
    day([]);

    expect(screen.getByText('Nothing scheduled for this day.')).toBeInTheDocument();
  });
});

/**
 * Changing the picked technician's day (the office, 2026-10-02): an "x" on
 * each visit, and "Add visit" at the top of the day.
 */
describe('changing a day from the panel', () => {
  const removable = { ...STOP, removable: true, notRemovableBecause: null };
  const done: AssignedStop = {
    ...SECOND_STOP,
    status: 'TECHNICIAN_SUBMITTED',
    finishedAt: '2026-12-08T16:00:00.000Z',
    removable: false,
    notRemovableBecause: 'FINISHED',
  };

  it('puts an x on a visit still to do, for somebody who may unassign', () => {
    day([removable, done], { onRemoveStop: vi.fn(async () => undefined) });

    expect(
      screen.getByRole('button', { name: `Take ${removable.propertyName} off Ernie Saavedra's day` }),
    ).toBeInTheDocument();
    // Handed in: the technician's work already, not something to take back.
    expect(
      screen.queryByRole('button', { name: `Take ${done.propertyName} off Ernie Saavedra's day` }),
    ).not.toBeInTheDocument();
  });

  it('has no x for somebody who may not unassign', () => {
    day([removable]);

    expect(screen.queryByRole('button', { name: /^Take / })).not.toBeInTheDocument();
  });

  it('offers Add visit at the top of the day, even an empty one, and hands the page the technician', () => {
    const onAddVisit = vi.fn();
    day([], { onAddVisit });

    fireEvent.click(screen.getByRole('button', { name: 'Add visit' }));

    expect(onAddVisit).toHaveBeenCalledWith(expect.objectContaining({ technicianId: 'tech-1' }));
  });

  it('has no add-visit button for somebody who may neither assign nor create', () => {
    day([removable]);

    expect(screen.queryByRole('button', { name: 'Add visit' })).not.toBeInTheDocument();
  });

  it('goes back to everybody from the head of the panel', () => {
    const onBack = vi.fn();
    day([STOP], { onBack });

    fireEvent.click(screen.getByRole('button', { name: 'All technicians' }));

    expect(onBack).toHaveBeenCalled();
    expect(screen.getByText('Dec 8, 2026')).toBeInTheDocument();
  });
});

/**
 * Back to the technician (the office, 2026-10-02: "add a button saying see
 * Moses location"): once a stop was picked the map had moved to that property,
 * and there was no way back to them.
 */
describe('following the technician on the map', () => {
  it('follows somebody with a position worth following, and says when it is', () => {
    const onFocusTechnician = vi.fn();
    const { rerender } = day([STOP], { onFocusTechnician });

    fireEvent.click(screen.getByRole('button', { name: 'Follow' }));
    expect(onFocusTechnician).toHaveBeenCalledWith('tech-1');

    rerender(
      <TechnicianDayPanel
        dateLabel="Dec 8, 2026"
        entry={entryOf([STOP])}
        following
        now={NOW}
        onBack={() => {}}
        onFocusTechnician={onFocusTechnician}
        status="LIVE_STILL"
      />,
    );
    expect(screen.getByRole('button', { name: 'Following' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('shows the day instead, for somebody whose position is old: the map never flies to last week', () => {
    const onFocusTechnician = vi.fn();
    day([STOP], {
      entryOver: { position: { ...entryOf([]).position!, recordedAt: ago(4 * 24 * 60 * MINUTE) } },
      onFocusTechnician,
    });

    expect(screen.queryByRole('button', { name: /Follow/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Show day' }));
    expect(onFocusTechnician).toHaveBeenCalledWith('tech-1');
  });
});

describe("what Jobber has on the technician's day besides their stops", () => {
  // The office, 2026-12-03: Jobber had six visits on one technician's day and
  // the map showed two. Invented streets.
  const TURNOVER: JobberOnlyStop = {
    jobberVisitId: 'visit-turnover',
    inspectionId: null,
    buildingId: 'building-9',
    propertyName: '300 Drum St',
    title: '300 Drum St - Zone 4 - Turnover - #44001',
    jobNumber: '21084',
    completed: false,
    why: 'Not an inspection, so not in the app',
  };
  const PACKAGE: JobberOnlyStop = {
    jobberVisitId: 'visit-package',
    inspectionId: 'inspection-9',
    buildingId: null,
    propertyName: '200 Valley Trl',
    title: '200 Valley Trl - Q4 Tenant Benefit Package',
    jobNumber: null,
    completed: true,
    why: 'In the app on November 25',
  };

  it('puts them on the same timeline as the stops, tagged, each with why it is not in the app', () => {
    const { container } = day([STOP], { entryOver: { jobberOnly: [TURNOVER, PACKAGE] } });

    // One list, not a second one under it: the count at the top is the count of the rows.
    expect(screen.queryByText('Also in Jobber')).toBeNull();
    expect(screen.getAllByText('JOBBER')).toHaveLength(2);
    expect(
      screen.getByText(
        '300 Drum St - Zone 4 - Turnover - #44001 · #21084 · Not an inspection, so not in the app · on the map, not in the drive order',
      ),
    ).toBeTruthy();
    expect(
      screen.getByText('200 Valley Trl - Q4 Tenant Benefit Package · closed in Jobber · In the app on November 25'),
    ).toBeTruthy();
    // One done (in Jobber) of three: the stop and the two Jobber visits.
    expect(container.textContent).toMatch(/1 of 3Done/);
    expect(container.querySelectorAll('ol > li')).toHaveLength(3);
  });

  it('lists what Jobber closed with the day so far, and what is open after the stops', () => {
    const { container } = day([STOP], { entryOver: { jobberOnly: [TURNOVER, PACKAGE] } });

    const text = container.textContent ?? '';
    expect(text.indexOf('200 Valley Trl')).toBeLessThan(text.indexOf('10458 Example Ln'));
    expect(text.indexOf('10458 Example Ln')).toBeLessThan(text.indexOf('300 Drum St'));
  });

  it('moves the map to one with a building, as a stop does', () => {
    const onSelectStop = vi.fn();
    day([STOP], { entryOver: { jobberOnly: [TURNOVER] }, onSelectStop });

    fireEvent.click(screen.getByRole('button', { name: /300 Drum St/ }));
    expect(onSelectStop).toHaveBeenCalledWith('building-9');
  });

  it('shows the day of somebody on Jobber work alone, rather than "nothing scheduled"', () => {
    day([], { entryOver: { jobberOnly: [TURNOVER] } });

    expect(screen.queryByText('Nothing scheduled for this day.')).toBeNull();
    expect(screen.getByText('300 Drum St')).toBeTruthy();
  });
});

/**
 * Somebody whose phone gives no location (2026-12-08): the app open, a visit
 * started, and nothing on the map or under it to say why there was no arrow,
 * speed or heading.
 */
describe('a technician whose phone gives no location', () => {
  const REFUSING = {
    recording: 'OFF',
    stoppedBecause: 'FOREGROUND_DENIED',
    foregroundPermission: 'DENIED',
    backgroundPermission: 'DENIED',
    servicesEnabled: true,
    platform: 'ios',
    appVersion: '1.4.0',
    updateId: null,
    appState: 'active',
    lastFixAt: null,
    queuedFixes: 0,
    reportedAt: ago(MINUTE),
  } as NonNullable<RosterEntry['phone']>['tracking'];
  const open = {
    technicianId: 'tech-1',
    displayName: 'Ernie Saavedra',
    app: { connected: true, lastSeenAt: ago(MINUTE) },
    tracking: REFUSING,
  } as NonNullable<RosterEntry['phone']>;
  const STARTED: AssignedStop = {
    ...STOP,
    status: 'IN_PROGRESS',
    // 21:03 UTC is 3:03 PM in Texas in December.
    startedAt: '2026-12-08T21:03:00.000Z',
  };
  const byApp = timelineOf(
    projection({
      projectedFinishAt: '2026-12-08T23:19:00.000Z',
      stopsRemaining: 1,
      current: {
        placeId: 'building-1',
        inspectionIds: ['inspection-1'],
        arrivedAt: '2026-12-08T21:03:00.000Z',
        source: 'APP',
        onSiteSeconds: 24 * 60,
        remainingSeconds: 16 * 60,
      },
      arrivals: [{ inspectionId: 'inspection-2', arriveAt: '2026-12-08T22:39:00.000Z', driveSeconds: 56 * 60 }],
    }),
  );

  it('says so, loudly and in full, and what to ask them', () => {
    day([STARTED, SECOND_STOP], { entryOver: { phone: open, position: null } });

    expect(screen.getByText('App open, no location')).toBeInTheDocument();
    const callOut = screen.getByRole('status');
    expect(callOut.textContent).toMatch(/Their phone does not allow the app to use location\./);
    expect(callOut.textContent).toMatch(/So there is no arrow, speed or heading for Ernie/);
    expect(callOut.textContent).toMatch(/no position has ever arrived from this phone/);
    expect(callOut.textContent).toMatch(
      /Ask Ernie to open Settings, TexasRenters Inspection, Location, and allow it\. While Using the App is enough\./,
    );
    expect(callOut.textContent).toMatch(/Ernie shows as Live when the next position arrives\./);
    // And where the app puts them.
    expect(callOut.textContent).toMatch(/At 10458 Example Ln since 3:03 PM, by the visit they started\./);
  });

  it('says where they are by the visit they started, and that it is not from GPS', () => {
    const { container } = day([STARTED, SECOND_STOP], {
      entryOver: { phone: open, position: null },
      route: { ...PLANNED, originKind: 'STARTED_VISIT', stops: [PLANNED.stops[0]!], legs: [PLANNED.legs[0]!] },
      timeline: byApp,
    });

    const text = container.textContent ?? '';
    expect(screen.getByText('HERE NOW')).toBeInTheDocument();
    expect(text).toMatch(/24 min on site so far/);
    expect(screen.getByText('Known from Start in the app, not from GPS')).toBeInTheDocument();
    expect(text).toMatch(/Started3:03 PM/);
    // The next stop is driven to from there, and the panel says from where.
    expect(text).toMatch(/56 min drive4:39 PM/);
    expect(text).toMatch(/suggested order from the visit they started/);
    expect(text).toMatch(/The drive is measured from 10458 Example Ln, where Ernie is, not from the office\./);
  });

  /**
   * Production, 2026-12-10: Start pressed at 9:56 on two visits 94 km apart.
   * The far one said "32 min on site so far", and On site said 1 h 04.
   */
  it('counts two Starts at once one time, and calls the one they are not at a Start', () => {
    const startedToo: AssignedStop = { ...SECOND_STOP, status: 'IN_PROGRESS', startedAt: STARTED.startedAt };
    const { container } = day([STARTED, startedToo], {
      entryOver: { phone: open, position: null },
      route: { ...PLANNED, originKind: 'STARTED_VISIT', stops: [PLANNED.stops[0]!], legs: [PLANNED.legs[0]!] },
      timeline: byApp,
    });

    const text = container.textContent ?? '';
    expect(screen.getByText('On site').previousElementSibling).toHaveTextContent('24 min');
    expect(text.match(/on site so far/g)).toHaveLength(1);
    expect(text).toMatch(/Move-out · In progress · started in the app, not handed in/);
  });

  /**
   * Production, 2026-12-10: a Start at 9:56 never handed in, and a work order
   * at another property completed in Jobber at 12:51. The map kept them "HERE
   * NOW" at the Start with 3 h 41 on site, the drive measured from there.
   */
  it('places them by the visit finished after a Start left open, and counts no time at the Start', () => {
    const leftOpen: AssignedStop = { ...STARTED, startedAt: '2026-12-08T15:56:00.000Z' };
    const workOrder: AssignedStop = { ...SECOND_STOP, status: 'COMPLETED', finishedAt: '2026-12-08T18:51:00.000Z' };
    const { container } = day([leftOpen, workOrder], {
      entryOver: { phone: open, position: null },
      route: {
        ...PLANNED,
        originKind: 'FINISHED_VISIT',
        origin: { latitude: 29.85, longitude: -95.18, recordedAt: '2026-12-08T18:51:00.000Z' },
      },
    });

    const text = container.textContent ?? '';
    expect(screen.queryByText('HERE NOW')).toBeNull();
    expect(text).not.toMatch(/on site so far/);
    expect(text).toMatch(
      /started in the app, not handed in; 10276 Sample Green Ct was finished after it, at 12:51 PM/,
    );
    expect(screen.getByText('On site').previousElementSibling).toHaveTextContent('–');
    expect(screen.getByRole('status').textContent).toMatch(
      /Last known at 10276 Sample Green Ct: finished there at 12:51 PM\./,
    );
    expect(text).toMatch(/suggested order from the last visit they finished, at 12:51 PM/);
    expect(text).toMatch(
      /The drive is measured from 10276 Sample Green Ct, the last visit Ernie finished, not from the office\./,
    );
  });

  it('never offers to follow them: there is no position to follow', () => {
    day([STARTED], { entryOver: { phone: open, position: null }, onFocusTechnician: vi.fn() });

    expect(screen.queryByRole('button', { name: /Follow/ })).toBeNull();
    expect(screen.getByRole('button', { name: 'Show day' })).toBeEnabled();
  });

  it('is plain, not a warning, when the phone stopped for the day by the office rule', () => {
    const offHours = {
      ...open,
      tracking: { ...REFUSING!, stoppedBecause: 'OFF_HOURS', foregroundPermission: 'GRANTED' },
    } as NonNullable<RosterEntry['phone']>;
    const { container } = day([STOP], { entryOver: { phone: offHours, position: null } });

    expect(container.textContent).toMatch(/shared only during office hours/);
    expect(container.textContent).not.toMatch(/Ask Ernie/);
    expect(container.textContent).not.toMatch(/no arrow, speed or heading/);
  });

  it('never calls an account nobody has signed in to a phone with a fault', () => {
    const never = { ...open, app: { connected: false, lastSeenAt: null, everSignedIn: false }, tracking: null };
    const { container } = day([STOP], { entryOver: { phone: never, position: null } });

    expect(screen.getByText('Never signed in')).toBeInTheDocument();
    expect(container.textContent).toMatch(/has never signed in to the app, so there is nothing to draw for Ernie/);
    expect(container.textContent).not.toMatch(/Ask Ernie/);
  });
});

describe('a technician on the road', () => {
  const DRIVING: Motion = {
    state: 'DRIVING',
    speedMetersPerSecond: 52 / 3.6,
    headingDegrees: 288,
    source: 'HANDSET',
    live: true,
    recordedAt: NOW - 8_000,
  };

  it('says how fast and which way, and puts "on the road now" between the day so far and the day ahead', () => {
    const DONE: AssignedStop = {
      ...STOP,
      inspectionId: 'inspection-done',
      propertyName: '418 Placeholder St',
      status: 'TECHNICIAN_SUBMITTED',
      finishedAt: '2026-12-08T15:40:00.000Z',
    };
    const { container } = day([DONE, STOP, SECOND_STOP], {
      motion: DRIVING,
      route: PLANNED,
      timeline: timelineOf(
        projection({
          arrivals: [{ inspectionId: 'inspection-2', arriveAt: '2026-12-08T21:36:00.000Z', driveSeconds: 540 }],
        }),
      ),
    });

    expect(screen.getByText('Live · driving')).toBeInTheDocument();
    expect(screen.getByText('52 km/h, heading WNW · 8 s ago')).toBeInTheDocument();
    expect(screen.getByText('On the way to 10276 Sample Green Ct.')).toBeInTheDocument();
    expect(screen.getByText('On the road now')).toBeInTheDocument();
    expect(screen.getByText('9 min from the next stop')).toBeInTheDocument();
    const text = container.textContent ?? '';
    expect(text.indexOf('418 Placeholder St')).toBeLessThan(text.indexOf('On the road now'));
    expect(text.indexOf('On the road now')).toBeLessThan(text.lastIndexOf('10276 Sample Green Ct'));
  });

  it('is not said of somebody standing at a stop, or of a day that is over', () => {
    day([STOP], { motion: null, route: PLANNED });
    expect(screen.queryByText('On the road now')).toBeNull();
  });
});

/**
 * The day in the four kinds of time, by the timesheet's own reading (the
 * canvas the office approved on 2026-12-10).
 */
describe('the day in four kinds of time', () => {
  // 8:00 AM in Texas on the day of NOW.
  const T0 = Date.parse('2026-12-08T14:00:00.000Z');
  const at = (minutes: number) => new Date(T0 + minutes * MINUTE).toISOString();
  const piece = (
    kind: 'ONSITE' | 'DRIVING' | 'STOP' | 'GENERAL',
    from: number,
    to: number,
    over: Record<string, unknown> = {},
  ) => ({
    kind,
    placeId: null,
    startedAt: at(from),
    endedAt: at(to),
    seconds: (to - from) * 60,
    quietSeconds: kind === 'GENERAL' ? (to - from) * 60 : 0,
    distanceMeters: null,
    stop: null,
    ...over,
  });
  const STORE = {
    id: 'seg-9',
    latitude: 29.85,
    longitude: -95.5,
    kind: 'BUSINESS' as const,
    name: 'A Hardware Store',
    address: null,
    category: 'shop=hardware',
  };
  const readingOf = (stretches: ReturnType<typeof piece>[]) => ({
    stretches,
    places: [
      { id: 'building-1', name: STOP.propertyName, latitude: 29.8, longitude: -95.5, inspectionIds: [STOP.inspectionId], jobber: [] },
      { id: 'building-2', name: SECOND_STOP.propertyName, latitude: 29.9, longitude: -95.5, inspectionIds: [SECOND_STOP.inspectionId], jobber: [] },
    ],
    firstFixAt: at(-31),
    lastFixAt: stretches[stretches.length - 1]!.endedAt,
    totals: {
      onSiteSeconds: stretches.filter((each) => each.kind === 'ONSITE').reduce((sum, each) => sum + each.seconds, 0),
      drivingSeconds: stretches.filter((each) => each.kind === 'DRIVING').reduce((sum, each) => sum + each.seconds, 0),
      stopSeconds: stretches.filter((each) => each.kind === 'STOP').reduce((sum, each) => sum + each.seconds, 0),
      generalSeconds: stretches.filter((each) => each.kind === 'GENERAL').reduce((sum, each) => sum + each.seconds, 0),
      stops: stretches.filter((each) => each.kind === 'STOP').length,
    },
  });
  const DAY = readingOf([
    piece('ONSITE', 0, 33, { placeId: 'building-1' }),
    piece('DRIVING', 33, 60, { distanceMeters: 11_000 }),
    piece('STOP', 60, 88, { stop: STORE }),
    piece('GENERAL', 88, 113, { distanceMeters: 300 }),
    piece('ONSITE', 113, 150, { placeId: 'building-2' }),
  ]);
  const done = { ...STOP, status: 'COMPLETED', startedAt: at(1), submittedAt: at(3), finishedAt: at(74) };

  it('gives the four figures, and says they add up to the day', () => {
    day([done, SECOND_STOP], { timeline: timelineOf(projection(), { reading: DAY }) });

    expect(screen.getByText('Stops · 1')).toBeInTheDocument();
    expect(screen.getByText('General time')).toBeInTheDocument();
    expect(
      screen.getByText(/The four add up to the day: 1 h 10 \+ 27 min \+ 28 min \+ 25 min = 2 h 30\./),
    ).toHaveTextContent('Set off 7:29 AM; the 31 min to the first job is not counted, as on the timesheet.');
  });

  /** Production, 2026-12-10: "23 min + 1 min + 1 min + 1 min = 23 min", with the three shown as "–". */
  it('leaves a kind the day did not have out of the sum, rather than calling it a minute', () => {
    const reading = readingOf([
      piece('ONSITE', 0, 33, { placeId: 'building-1' }),
      piece('DRIVING', 33, 60, { distanceMeters: 11_000 }),
      piece('ONSITE', 60, 97, { placeId: 'building-2' }),
    ]);
    const { container } = day([done, SECOND_STOP], { timeline: timelineOf(projection(), { reading }) });

    expect(container.textContent).toMatch(/They add up to the day: 1 h 10 \+ 27 min = 1 h 37\./);
    expect(container.textContent).not.toMatch(/\+ 1 min/);
    expect(screen.getByText('Stops · 0').closest('div')).toHaveTextContent('–');
  });

  /**
   * Production, 2026-12-10: "Driving –" for half an hour beside "Live ·
   * driving 72 km/h". The drive counts once it reaches a property; until then
   * it is said.
   */
  it('says how long since they left the last property, on a day still going', () => {
    const left = {
      ...readingOf([
        piece('ONSITE', 0, 33, { placeId: 'building-1' }),
        piece('DRIVING', 33, 60, { distanceMeters: 11_000 }),
        piece('ONSITE', 60, 97, { placeId: 'building-2' }),
      ]),
      lastFixAt: at(126),
    };
    const { container } = day([done, SECOND_STOP], { timeline: timelineOf(projection(), { reading: left }) });

    expect(container.textContent).toMatch(
      /Left 10276 Sample Green Ct at 9:37 AM; the 29 min since counts when they reach the next property, as on the timesheet\./,
    );
    // The bar ends where the day so far does, not at "now".
    expect(container.textContent).not.toMatch(/1 h 37 so far/);
    expect(container.textContent).toMatch(/1 h 379:37 AM/);
  });

  it('says nothing of the time after the last property on a day that is over, or while they are still there', () => {
    const left = { ...DAY, lastFixAt: at(180) };
    const { container, unmount } = day([done, SECOND_STOP], {
      live: false,
      timeline: timelineOf(projection(), { reading: left }),
    });
    expect(container.textContent).not.toMatch(/Left /);
    unmount();

    const there = day([done, SECOND_STOP], { timeline: timelineOf(projection(), { reading: DAY }) });
    expect(there.container.textContent).not.toMatch(/Left /);
  });

  /** Production, 2026-12-10: "1 h 01 + 27 min + 26 min = 1 h 53". */
  it('sums the minutes it shows, so the line adds up', () => {
    const seconds = (kind: 'ONSITE' | 'DRIVING' | 'GENERAL', from: number, length: number, over = {}) => ({
      ...piece(kind, from, from + 1, over),
      endedAt: new Date(T0 + from * MINUTE + length * 1000).toISOString(),
      seconds: length,
      quietSeconds: kind === 'GENERAL' ? length : 0,
    });
    // 60.5, 26.5 and 25.5 minutes: 61 + 27 + 26 shown, 112.5 in all.
    const reading = readingOf([
      seconds('ONSITE', 0, 3_630, { placeId: 'building-1' }),
      seconds('DRIVING', 61, 1_590),
      seconds('GENERAL', 88, 1_530),
    ]);
    const { container } = day([done, SECOND_STOP], { timeline: timelineOf(projection(), { reading }) });

    expect(container.textContent).toMatch(/They add up to the day: 1 h 01 \+ 27 min \+ 26 min = 1 h 54\./);
  });

  it('gives no sum for a day of one kind of time', () => {
    const reading = readingOf([piece('ONSITE', 0, 23, { placeId: 'building-1' })]);
    const { container } = day([done], { timeline: timelineOf(projection(), { reading }) });

    expect(container.textContent).not.toMatch(/add up to the day/);
    expect(container.textContent).toMatch(/Set off 7:29 AM; the 31 min to the first job is not counted/);
  });

  it('lists the drive, the stop and the silence between two jobs, and opens the stop on the map', () => {
    const onShowStop = vi.fn();
    day([done, SECOND_STOP], { onShowStop, timeline: timelineOf(projection(), { reading: DAY }) });

    expect(screen.getByText('Between jobs')).toBeInTheDocument();
    expect(screen.getByText('Drove 27 min · 11 km')).toBeInTheDocument();
    expect(screen.getByText(/^Stop 28 min/)).toBeInTheDocument();
    expect(screen.getByText('Phone silent 25 min')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /A Hardware Store · 9:00 AM to 9:28 AM/ }));
    expect(onShowStop).toHaveBeenCalledWith(expect.objectContaining({ kind: 'STOP', startedAt: at(60) }));
  });

  it('puts the app’s Start and Submit beside the positions, and says when a visit was handed in late', () => {
    day([done, SECOND_STOP], { timeline: timelineOf(projection(), { reading: DAY }) });

    expect(screen.getByText(/33 min on site/)).toHaveTextContent('the app says 2 min: Start 8:01 AM, Submit 8:03 AM');
  });

  it('says when a visit was handed in long after they left it', () => {
    const late = { ...done, submittedAt: at(74) };
    day([late, SECOND_STOP], { timeline: timelineOf(projection(), { reading: DAY }) });

    expect(screen.getByText(/33 min on site/)).toHaveTextContent(
      'the app: 8:01 AM to 9:14 AM · handed in at 9:14 AM, 41 min after leaving',
    );
  });

  it('says where they are now, and how long they have been there today', () => {
    const back = readingOf([
      piece('ONSITE', 0, 33, { placeId: 'building-1' }),
      piece('DRIVING', 33, 45),
      piece('ONSITE', 45, 445, { placeId: 'building-1' }),
    ]);
    day([STOP], { status: 'LIVE_STILL', timeline: timelineOf(projection(), { reading: back }) });

    expect(screen.getByText('HERE NOW')).toBeInTheDocument();
    expect(screen.getByText('Away')).toBeInTheDocument();
    expect(screen.getByText(/^Back at 8:45 AM · 6 h 42 so far, 7 h 15 there today/)).toBeInTheDocument();
  });

  it('on a day that is over, says so, and offers today rather than following them', () => {
    const onOpenToday = vi.fn();
    day([done, SECOND_STOP], {
      dateLabel: 'Dec 1, 2026',
      live: false,
      onFocusTechnician: () => {},
      onOpenToday,
      timeline: timelineOf(projection(), { reading: DAY }),
    });

    expect(screen.getByText('Day over')).toBeInTheDocument();
    expect(screen.getAllByText('Last at work 10:30 AM').length).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: /^Follow/ })).not.toBeInTheDocument();
    // Short enough to fit beside "Add visit": "Show Wed, De…" was cut off (2026-12-10).
    expect(screen.getByRole('button', { name: 'Show day' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Open today' }));
    expect(onOpenToday).toHaveBeenCalled();
  });

  it('offers a stop as the location of a visit marked done there with none on file', async () => {
    const onLocateFromStop = vi.fn().mockResolvedValue(undefined);
    const unplaced = {
      ...SECOND_STOP,
      inspectionId: 'inspection-3',
      buildingId: 'building-3',
      propertyName: '3 Fixture Rd',
      status: 'COMPLETED',
      finishedAt: at(86),
    };
    day([done, unplaced], {
      onLocateFromStop,
      timeline: timelineOf(projection(), {
        reading: readingOf([
          piece('ONSITE', 0, 33, { placeId: 'building-1' }),
          piece('STOP', 60, 88, { stop: STORE }),
          piece('DRIVING', 88, 100),
        ]),
        untimedInspectionIds: ['inspection-3'],
      }),
    });

    expect(screen.getByText('Probably 3 Fixture Rd.')).toBeInTheDocument();
    expect(screen.getByText(/no location on file, not timed · Done 9:26 AM/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Use this stop as 3 Fixture Rd’s location' }));
    expect(onLocateFromStop).toHaveBeenCalledWith(expect.objectContaining({ inspectionId: 'inspection-3' }), 'seg-9');
  });
});
