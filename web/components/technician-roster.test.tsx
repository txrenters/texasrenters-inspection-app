import type {
  AssignedStop,
  JobberOnlyStop,
  RemainderProjection,
  TechnicianDayTimeline,
  TechnicianRoute,
} from '@texasrenters/shared';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  buildRoster,
  isOnTheDay,
  rosterLine,
  rosterPresence,
  TechnicianRoster,
  type RosterEntry,
} from './technician-roster';

/**
 * What the panel is allowed to claim.
 *
 * The bug these exist for: the planner correctly refused to route a technician
 * whose position was off the road network, and the panel printed the refusal
 * *and* "1 min driving - 0.0 km - suggested order" directly beneath it, with
 * the stop numbered. Two contradictory statements, one of them invented.
 *
 * The cause was reading `route.stops` as "a route exists". Stops are the day's
 * work and are returned whether or not anything was planned. So these assert on
 * the pairing -- what must be absent when the refusal is shown -- rather than
 * only that the refusal appears, which the broken version would also have
 * passed.
 */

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

/** A day's timeline around a projection, with nothing else in it but what a test sets. */
const timelineOf = (
  projectionValue: RemainderProjection,
  stops: TechnicianDayTimeline['stops'] = [],
): TechnicianDayTimeline => ({
  technicianId: 'tech-1',
  segments: [],
  totals: { onSiteSeconds: 0, travellingSeconds: 0, shiftSeconds: 0, visits: 0 },
  projection: projectionValue,
  stops,
  untimedInspectionIds: [],
});

/** A day's projection with nothing in it but what a test sets. */
const projection = (over: Partial<RemainderProjection>): RemainderProjection => ({
  projectedFinishAt: null,
  remainingSeconds: 0,
  stopsRemaining: 0,
  perVisitSeconds: 40 * 60,
  basis: 'ESTIMATED',
  current: null,
  arrivals: [],
  ...over,
});

function entries(stops: AssignedStop[]): RosterEntry[] {
  return [
    {
      technicianId: 'tech-1',
      displayName: 'Ernie Saavedra',
      stops,
      position: {
        technicianId: 'tech-1',
        latitude: 8.48164,
        longitude: 123.806345,
        recordedAt: new Date().toISOString(),
      } as RosterEntry['position'],
    },
  ];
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
  origin: { latitude: 8.48164, longitude: 123.806345, recordedAt: new Date().toISOString() },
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

describe('a route the planner refused', () => {
  it('says why, and claims nothing else', () => {
    render(
      <TechnicianRoster
        entries={entries([STOP])}
        onSelect={() => {}}
        route={REFUSED}
        selectedId="tech-1"
      />,
    );

    expect(screen.getByText(/no suggested order/i)).toBeInTheDocument();

    // The three things that must not appear beside it. Each of these rendered
    // in the broken version, because each was gated on `stops.length`.
    expect(screen.queryByText(/suggested order$/)).not.toBeInTheDocument();
    expect(screen.queryByText(/driving/)).not.toBeInTheDocument();
    expect(screen.queryByText(/estimated from speed limits/i)).not.toBeInTheDocument();

    // The work is still listed -- refusing to order a day is not refusing to
    // show it.
    expect(screen.getByText('10458 Example Ln')).toBeInTheDocument();
  });

  it('does not number stops it has not put in an order', () => {
    render(
      <TechnicianRoster
        entries={entries([STOP, SECOND_STOP])}
        onSelect={() => {}}
        route={REFUSED}
        selectedId="tech-1"
      />,
    );

    // A numeral beside a stop reads as a position in a recommended sequence.
    // With nothing planned there is no sequence, so there must be no numeral.
    expect(screen.queryByText('1')).not.toBeInTheDocument();
    expect(screen.queryByText('2')).not.toBeInTheDocument();
  });

  it('never shows a refusal and a drive time together', () => {
    // The specific contradiction from the screenshot: a zero total formatted
    // as "1 min", because `formatDuration` floors at one minute.
    const { container } = render(
      <TechnicianRoster
        entries={entries([STOP])}
        onSelect={() => {}}
        route={REFUSED}
        selectedId="tech-1"
      />,
    );

    const text = container.textContent ?? '';
    expect(text).toMatch(/no suggested order/i);
    expect(text).not.toMatch(/1 min/);
    expect(text).not.toMatch(/0\.0 km/);
  });
});

describe('a route the planner produced', () => {
  const PLANNED: TechnicianRoute = {
    technicianId: 'tech-1',
    origin: { latitude: 29.75, longitude: -95.37, recordedAt: new Date().toISOString() },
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
      {
        fromStopId: 'inspection-2',
        toStopId: 'inspection-1',
        distanceMeters: 46068,
        durationSeconds: 2471,
      },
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

  it('shows the order, the total and the estimate caveat', () => {
    const { container } = render(
      <TechnicianRoster
        entries={entries([STOP, SECOND_STOP])}
        onSelect={() => {}}
        route={PLANNED}
        selectedId="tech-1"
      />,
    );

    const text = container.textContent ?? '';
    expect(text).toMatch(/1 hr 1 min/);
    expect(text).toMatch(/suggested order/);
    expect(text).toMatch(/estimated from speed limits/i);
    expect(text).not.toMatch(/no suggested order/i);
  });

  it('keeps a finished stop on the list, greyed, with when it was done and how long it took', () => {
    const DONE: AssignedStop = {
      inspectionId: 'inspection-done',
      buildingId: 'building-done',
      propertyName: '3851 Placeholder Oak Drive',
      inspectionType: 'OCCUPIED',
      status: 'TECHNICIAN_SUBMITTED',
      // 16:40 UTC is 11:40 AM in Texas.
      finishedAt: '2026-09-14T16:40:00.000Z',
    };
    const { container } = render(
      <TechnicianRoster
        entries={entries([DONE, STOP, SECOND_STOP])}
        onSelect={() => {}}
        route={PLANNED}
        selectedId="tech-1"
        timeline={timelineOf(projection({}), [
          {
            buildingId: 'building-done',
            propertyName: '3851 Placeholder Oak Drive',
            inspectionIds: ['inspection-done'],
            onSiteSeconds: 42 * 60,
            driveToSeconds: 12 * 60,
          },
        ])}
      />,
    );

    const text = container.textContent ?? '';
    expect(text).toMatch(/Done 11:40 AM/);
    expect(text).toMatch(/12 min drive · 42 min on site · 54 min total/);
    // The day's history, added up.
    expect(text).toMatch(/1 done · 54 min total · 12 min driving · 42 min on site/);
    // The person's row counts what is done out of the whole day.
    expect(text).toMatch(/1\/3 done/);
    // Listed first, before anything still to do.
    expect(text.indexOf('Placeholder Oak')).toBeLessThan(text.indexOf('Sample'));
  });

  it('shows each visit as the app recorded it: Start to Submit, and the drive between', () => {
    // 14:55Z is 9:55 AM in Texas. The trail would have estimated these; the
    // office asked for the inspections' own times.
    const OAK: AssignedStop = {
      inspectionId: 'inspection-oak',
      buildingId: 'building-oak',
      propertyName: '4371 Pretend Oaks',
      inspectionType: 'OCCUPIED',
      status: 'TECHNICIAN_SUBMITTED',
      finishedAt: '2026-09-14T15:24:00.000Z',
      startedAt: '2026-09-14T14:55:00.000Z',
      submittedAt: '2026-09-14T15:24:00.000Z',
    };
    const TESTVILLE: AssignedStop = {
      ...OAK,
      inspectionId: 'inspection-testville',
      buildingId: 'building-testville',
      propertyName: '1187 testville',
      finishedAt: '2026-09-14T15:42:00.000Z',
      startedAt: '2026-09-14T15:32:00.000Z',
      submittedAt: '2026-09-14T15:42:00.000Z',
    };
    const { container } = render(
      <TechnicianRoster
        entries={entries([OAK, TESTVILLE, STOP])}
        onSelect={() => {}}
        route={PLANNED}
        selectedId="tech-1"
        timeline={timelineOf(projection({}))}
      />,
    );

    const text = container.textContent ?? '';
    expect(text).toMatch(/Done 10:24 AMStarted 9:55 AM/);
    expect(text).toMatch(/8 min drive from 4371 Pretend Oaks · 10 min on site/);
    expect(text).toMatch(/2 done · 39 min on site · 8 min driving · 47 min total/);
    expect(text).toMatch(/Start to Submit in the app/);
    expect(text).toMatch(/Texas time/);
  });

  it('marks the next stop, and says where the technician is', () => {
    render(
      <TechnicianRoster
        entries={entries([STOP, SECOND_STOP])}
        onSelect={() => {}}
        route={PLANNED}
        selectedId="tech-1"
        timeline={timelineOf(
          projection({
            current: {
              placeId: 'building-2',
              inspectionIds: ['inspection-2'],
              arrivedAt: '2026-09-14T14:38:00.000Z',
              onSiteSeconds: 600,
              remainingSeconds: 1800,
            },
          }),
        )}
      />,
    );

    // At the first stop in the route, so the second is next.
    expect(screen.getByText(/At 10276 Sample Green Ct/)).toBeInTheDocument();
    expect(screen.getByText('Next')).toBeInTheDocument();
    // The word says "next"; the green stays on the map's pin, so the list has
    // no coloured words (console-development).
    expect(screen.getByText('10458 Example Ln').parentElement?.className).not.toMatch(/text-map-technician/);
  });

  it('says the times include traffic when Google drew the route', () => {
    // The caveat sat under every route, including every one Google had timed
    // against traffic -- which in production was all of them.
    const { container } = render(
      <TechnicianRoster
        entries={entries([STOP, SECOND_STOP])}
        onSelect={() => {}}
        route={{ ...PLANNED, source: 'GOOGLE_TRAFFIC' }}
        selectedId="tech-1"
      />,
    );

    const text = container.textContent ?? '';
    expect(text).toMatch(/drive times include traffic/i);
    expect(text).not.toMatch(/speed limits/i);
    expect(text).not.toMatch(/without traffic/i);
  });

  it('says nothing about the times when it cannot tell which router drew them', () => {
    const { container } = render(
      <TechnicianRoster
        entries={entries([STOP, SECOND_STOP])}
        onSelect={() => {}}
        route={{ ...PLANNED, source: null }}
        selectedId="tech-1"
      />,
    );

    expect(container.textContent).not.toMatch(/traffic/i);
  });

  it('lists the stops in the order the route recommends, not alphabetically', () => {
    // `entries` is given Example Ln first; the route puts Sample first. The
    // panel must follow the route, or the numerals label the wrong properties.
    const { container } = render(
      <TechnicianRoster
        entries={entries([STOP, SECOND_STOP])}
        onSelect={() => {}}
        route={PLANNED}
        selectedId="tech-1"
      />,
    );

    const text = container.textContent ?? '';
    expect(text.indexOf('Sample')).toBeLessThan(text.indexOf('Example Ln'));
  });

  it('shows how long they have been at the stop under way, not a drive to it', () => {
    /**
     * The live map, 14 September: the stop Moses was twenty-nine minutes into
     * showed a drive and an arrival time, as though he had yet to get there.
     */
    const { container } = render(
      <TechnicianRoster
        entries={entries([STOP, SECOND_STOP])}
        onSelect={() => {}}
        timeline={timelineOf(projection({
          current: {
            placeId: 'building-2',
            inspectionIds: ['inspection-2'],
            arrivedAt: '2026-09-14T14:38:00.000Z',
            onSiteSeconds: 29 * 60,
            remainingSeconds: 11 * 60,
          },
        }))}
        route={PLANNED}
        selectedId="tech-1"
      />,
    );

    const text = container.textContent ?? '';
    expect(text).toMatch(/on site 29 min/);
    // Not the twenty minutes of driving the route drew to it.
    expect(text).not.toMatch(/20 min/);
  });

  it('gives a stop ahead its arrival in Texas time', () => {
    const { container } = render(
      <TechnicianRoster
        entries={entries([STOP, SECOND_STOP])}
        onSelect={() => {}}
        timeline={timelineOf(projection({
          arrivals: [
            { inspectionId: 'inspection-2', arriveAt: '2026-09-14T15:25:00.000Z', driveSeconds: 1200 },
          ],
        }))}
        route={PLANNED}
        selectedId="tech-1"
      />,
    );

    // 15:25 UTC is 10:25 AM in Texas in September, whatever zone this runs in.
    expect(container.textContent).toMatch(/10:25 AM/);
  });
});

/**
 * Taking the map to one stop.
 *
 * The panel listed the day as plain text, so a dispatcher reading one stop's
 * address had no way to find it among five hundred and forty-eight property
 * pins. Selecting a stop moves the map to it -- while leaving the technician
 * selected, which is what keeps their round highlighted and their route drawn.
 */
describe('choosing a stop', () => {
  it('reports the building, so the map can move to it', () => {
    const onSelectStop = vi.fn();
    render(
      <TechnicianRoster
        entries={entries([STOP])}
        onSelect={() => {}}
        onSelectStop={onSelectStop}
        selectedId="tech-1"
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /10458 Example Ln/ }));
    expect(onSelectStop).toHaveBeenCalledWith('building-1');
  });

  it('clears the focus when the shown stop is chosen again', () => {
    // The way out is the same control as the way in, matching how selecting a
    // technician already works.
    const onSelectStop = vi.fn();
    render(
      <TechnicianRoster
        entries={entries([STOP])}
        onSelect={() => {}}
        onSelectStop={onSelectStop}
        selectedId="tech-1"
        selectedStopBuildingId="building-1"
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /10458 Example Ln/ }));
    expect(onSelectStop).toHaveBeenCalledWith(null);
  });

  it('leaves a stop with no building unpressable', () => {
    // It says "not on the map" already. Making it look like a control and then
    // doing nothing is worse than leaving it plain.
    const onSelectStop = vi.fn();
    render(
      <TechnicianRoster
        entries={entries([{ ...STOP, buildingId: null }])}
        onSelect={() => {}}
        onSelectStop={onSelectStop}
        selectedId="tech-1"
      />,
    );

    expect(screen.queryByRole('button', { name: /10458 Example Ln/ })).toBeNull();
    expect(screen.getByText(/not on the map/)).toBeTruthy();
  });

  it('still lists the stops when no handler is supplied', () => {
    // The prop is optional; the panel is used without it in tests and could be
    // elsewhere, and losing the day's work would be the worse failure.
    render(<TechnicianRoster entries={entries([STOP])} onSelect={() => {}} selectedId="tech-1" />);
    expect(screen.getByText('10458 Example Ln')).toBeTruthy();
  });

  it('shows the inspection type for each stop', () => {
    render(<TechnicianRoster entries={entries([STOP])} onSelect={() => {}} selectedId="tech-1" />);
    // In the navigation's words, and the status badges' (console-development).
    expect(screen.getByText('Move-in')).toBeTruthy();
    expect(screen.getByText(/· Scheduled/)).toBeTruthy();
  });

  it('says which day is empty, not "today" for every date', () => {
    render(<TechnicianRoster dayPhrase="on Oct 5, 2026" entries={[]} onSelect={() => {}} selectedId={null} />);
    expect(screen.getByText(/Nobody has work scheduled on Oct 5, 2026/)).toBeTruthy();
  });
});

describe('a technician working with a stalled location', () => {
  // Two and a half hours later, 1:32 PM on that Monday: a stalled location is
  // only called that inside office hours, and the real clock is often outside
  // them when this runs.
  beforeEach(() => {
    vi.useFakeTimers({ now: Date.parse('2026-09-14T18:32:00.000Z'), toFake: ['Date'] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('reads as the app open with the location paused, not as a last report hours ago', () => {
    // 16:02 UTC is 11:02 AM in Texas. Two and a half hours of submitted
    // inspections later, the row used to say only "2 hours ago".
    const working: RosterEntry = {
      ...entries([STOP])[0],
      position: {
        technicianId: 'tech-1',
        latitude: 29.9,
        longitude: -95.5,
        recordedAt: '2026-09-14T16:02:19.000Z',
        app: { connected: true, lastSeenAt: new Date().toISOString() },
      } as RosterEntry['position'],
    };

    render(<TechnicianRoster entries={[working]} onSelect={() => {}} selectedId={null} />);

    expect(screen.getByRole('button', { name: /Ernie Saavedra/ })).toHaveTextContent(
      'App open · location paused since 11:02 AM',
    );
  });
});

/**
 * Changing the selected technician's day from the roster (the office,
 * 2026-10-02): an "x" on each visit, and "+ Add visit" under the day.
 */
describe('changing a day from the roster', () => {
  const removable = { ...STOP, removable: true, notRemovableBecause: null };
  const done: AssignedStop = {
    ...SECOND_STOP,
    status: 'TECHNICIAN_SUBMITTED',
    finishedAt: '2026-10-02T15:00:00.000Z',
    removable: false,
    notRemovableBecause: 'FINISHED',
  };

  it('puts an x on a visit still to do, for somebody who may unassign', () => {
    render(
      <TechnicianRoster
        entries={entries([removable, done])}
        onRemoveStop={vi.fn(async () => undefined)}
        onSelect={() => {}}
        selectedId="tech-1"
      />,
    );

    expect(
      screen.getByRole('button', { name: `Take ${removable.propertyName} off Ernie Saavedra's day` }),
    ).toBeInTheDocument();
    // Handed in: the technician's work already, not something to take back.
    expect(
      screen.queryByRole('button', { name: `Take ${done.propertyName} off Ernie Saavedra's day` }),
    ).not.toBeInTheDocument();
  });

  it('has no x for somebody who may not unassign', () => {
    render(<TechnicianRoster entries={entries([removable])} onSelect={() => {}} selectedId="tech-1" />);

    expect(screen.queryByRole('button', { name: /^Take / })).not.toBeInTheDocument();
  });

  it('offers Add visit at the top of the day, even an empty one, and hands the page the technician', () => {
    const onAddVisit = vi.fn();
    render(<TechnicianRoster entries={entries([])} onAddVisit={onAddVisit} onSelect={() => {}} selectedId="tech-1" />);

    fireEvent.click(screen.getByRole('button', { name: 'Add visit' }));

    expect(onAddVisit).toHaveBeenCalledWith(expect.objectContaining({ technicianId: 'tech-1' }));
  });

  it('has no add-visit button for somebody who may neither assign nor create', () => {
    render(<TechnicianRoster entries={entries([removable])} onSelect={() => {}} selectedId="tech-1" />);

    expect(screen.queryByRole('button', { name: 'Add visit' })).not.toBeInTheDocument();
  });
});

/**
 * "See Moses's location" (the office, 2026-10-02): once a stop was picked, the
 * map had moved to that property, and clicking the technician's name only
 * collapsed their list -- there was no way back to them.
 */
describe('back to the technician', () => {
  it('has a button that takes the map back to them, and leaves the list open', () => {
    const onFocusTechnician = vi.fn();
    const onSelect = vi.fn();
    render(
      <TechnicianRoster
        entries={entries([STOP])}
        onFocusTechnician={onFocusTechnician}
        onSelect={onSelect}
        selectedId="tech-1"
        selectedStopBuildingId="building-1"
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'See Ernie’s location' }));

    expect(onFocusTechnician).toHaveBeenCalledWith('tech-1');
    // Not a selection change, so the day stays open.
    expect(onSelect).not.toHaveBeenCalled();
    expect(screen.getByText(STOP.propertyName)).toBeInTheDocument();
  });

  it('is there but disabled when they have reported no position', () => {
    const [entry] = entries([STOP]);
    render(
      <TechnicianRoster
        entries={[{ ...entry!, position: null }]}
        onFocusTechnician={vi.fn()}
        onSelect={() => {}}
        selectedId="tech-1"
      />,
    );

    expect(screen.getByRole('button', { name: 'See Ernie’s location' })).toBeDisabled();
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
  const withJobber = (stops: AssignedStop[], jobberOnly: JobberOnlyStop[]): RosterEntry[] =>
    entries(stops).map((entry) => ({ ...entry, jobberOnly }));

  it('lists them under the stops, each with why it is not in the app', () => {
    render(
      <TechnicianRoster entries={withJobber([STOP], [TURNOVER, PACKAGE])} onSelect={() => {}} selectedId="tech-1" />,
    );

    expect(screen.getByText('Also in Jobber')).toBeTruthy();
    expect(screen.getByText('300 Drum St')).toBeTruthy();
    expect(screen.getByText('300 Drum St - Zone 4 - Turnover - #44001 · #21084')).toBeTruthy();
    expect(screen.getByText('Not an inspection, so not in the app')).toBeTruthy();
    expect(screen.getByText('Done in Jobber · In the app on November 25 · not on the map')).toBeTruthy();
  });

  it('counts them in the day, as Jobber does', () => {
    render(<TechnicianRoster entries={withJobber([STOP], [TURNOVER, PACKAGE])} onSelect={() => {}} selectedId={null} />);

    // One done (in Jobber) of three: the stop and the two Jobber visits.
    expect(screen.getByText('1/3 done')).toBeTruthy();
  });

  it('moves the map to one with a building, as a stop does', () => {
    const onSelectStop = vi.fn();
    render(
      <TechnicianRoster
        entries={withJobber([STOP], [TURNOVER])}
        onSelect={() => {}}
        onSelectStop={onSelectStop}
        selectedId="tech-1"
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /300 Drum St/ }));
    expect(onSelectStop).toHaveBeenCalledWith('building-9');
  });

  it('shows the day of somebody on Jobber work alone, rather than "nothing scheduled"', () => {
    render(<TechnicianRoster entries={withJobber([], [TURNOVER])} onSelect={() => {}} selectedId="tech-1" />);

    expect(screen.queryByText('Nothing scheduled for this day.')).toBeNull();
    expect(screen.getByText('300 Drum St')).toBeTruthy();
  });

  it('keeps somebody with Jobber work alone on the day', () => {
    expect(isOnTheDay({ ...entries([])[0]!, jobberOnly: [TURNOVER] })).toBe(true);
    expect(isOnTheDay(entries([])[0]!)).toBe(false);
  });
});

/**
 * Somebody whose phone has sent no position, or none lately (2026-12-08).
 *
 * Whether an app was open reached the map only on a technician's last
 * position. A phone that had never sent one -- a location permission refused
 * on its first day -- left its technician "Offline, no position reported"
 * through every inspection they walked.
 */
describe('a technician whose phone gives no position', () => {
  // Tuesday 2026-12-08, 9:30 AM in Texas.
  const now = Date.parse('2026-12-08T15:30:00.000Z');
  beforeEach(() => {
    vi.useFakeTimers({ now, toFake: ['Date'] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const assignment = { technicianId: 'tech-1', displayName: 'Amy Example', stops: [STOP] };
  const refusing = {
    technicianId: 'tech-1',
    displayName: 'Amy Example',
    app: { connected: true, lastSeenAt: '2026-12-08T15:29:00.000Z' },
    tracking: {
      recording: 'OFF',
      stoppedBecause: 'FOREGROUND_DENIED',
      foregroundPermission: 'DENIED',
      backgroundPermission: 'DENIED',
      servicesEnabled: true,
      platform: 'ios',
      appVersion: '1.4.1',
      updateId: null,
      appState: 'active',
      lastFixAt: null,
      queuedFixes: 0,
      reportedAt: '2026-12-08T15:29:00.000Z',
    },
  } as const;

  it('gets their phone on the row they already have, and a phone alone adds no row', () => {
    const roster = buildRoster([], [assignment], [
      refusing,
      { ...refusing, technicianId: 'tech-idle', displayName: 'Nobody Booked' },
    ]);

    expect(roster).toHaveLength(1);
    expect(roster[0]?.phone).toBe(refusing);
  });

  it('is online with the app open, though there is no position', () => {
    const [entry] = buildRoster([], [assignment], [refusing]);

    expect(rosterPresence(entry!, now)).toBe('ONLINE');
    // And offline as before when the phones say nothing about them.
    expect(rosterPresence(buildRoster([], [assignment])[0]!, now)).toBe('OFFLINE');
  });

  it('says the app is open and that the phone does not allow location', () => {
    const roster = buildRoster([], [assignment], [refusing]);

    render(<TechnicianRoster entries={roster} onSelect={() => {}} selectedId={null} />);

    const row = screen.getByRole('button', { name: new RegExp(assignment.displayName) });
    expect(row).toHaveTextContent('App open · the phone does not allow location');
    expect(row).not.toHaveTextContent(/no position reported/i);
  });

  it('says when the app was last open, before how old the position is', () => {
    const closed = { ...refusing, app: { connected: false, lastSeenAt: '2026-12-04T23:04:00.000Z' }, tracking: null };
    const position = {
      technicianId: 'tech-1',
      latitude: 29.9,
      longitude: -95.5,
      recordedAt: '2026-12-04T23:04:00.000Z',
      app: { connected: false, lastSeenAt: null },
    } as RosterEntry['position'];
    const [entry] = buildRoster([position!], [assignment], [closed]);

    expect(rosterLine(entry!, now)).toMatch(/^App last open Fri 5:04 PM · position /);
  });

  it('leaves the row of somebody reporting as it was', () => {
    const position = {
      technicianId: 'tech-1',
      latitude: 29.9,
      longitude: -95.5,
      recordedAt: '2026-12-08T15:29:30.000Z',
      app: { connected: true, lastSeenAt: '2026-12-08T15:29:30.000Z' },
    } as RosterEntry['position'];
    const healthy = { ...refusing, tracking: { ...refusing.tracking, recording: 'BACKGROUND', stoppedBecause: null } };
    const [entry] = buildRoster([position!], [assignment], [healthy as never]);

    expect(rosterLine(entry!, now)).not.toMatch(/App/);
  });

  it('still says "No position reported" for a phone that has never said anything', () => {
    const silent = { ...refusing, app: { connected: false, lastSeenAt: null }, tracking: null };

    expect(rosterLine(buildRoster([], [assignment], [silent])[0]!, now)).toBe('No position reported');
    expect(rosterLine(buildRoster([], [assignment])[0]!, now)).toBe('No position reported');
  });
});

/**
 * A technician whose app nobody has seen open (2026-12-09).
 *
 * The office looked at the map on a Tuesday of work orders done in Jobber and
 * saw five rows that said "Offline" and "No position reported", or a position
 * four days old. What a read of the database then said -- this phone was last
 * in touch on Friday, that account has never signed in -- is what each row
 * says now.
 */
describe('a technician whose app nobody has seen open', () => {
  // Tuesday 2026-12-08, noon in Texas.
  const now = Date.parse('2026-12-08T18:00:00.000Z');
  beforeEach(() => {
    vi.useFakeTimers({ now, toFake: ['Date'] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  type Phone = NonNullable<Parameters<typeof buildRoster>[2]>[number];
  const assignment = { technicianId: 'tech-1', displayName: 'Amy Example', stops: [STOP] };
  const phone = (app: Partial<Phone['app']>, tracking: Phone['tracking'] = null): Phone => ({
    technicianId: 'tech-1',
    displayName: 'Amy Example',
    app: { connected: false, lastSeenAt: null, ...app },
    tracking,
  });
  const refusing = {
    recording: 'OFF',
    stoppedBecause: 'FOREGROUND_DENIED',
    foregroundPermission: 'DENIED',
    backgroundPermission: 'DENIED',
    servicesEnabled: true,
    platform: 'ios',
    appVersion: '1.4.1',
    updateId: null,
    appState: 'active',
    lastFixAt: null,
    queuedFixes: 0,
    reportedAt: '2026-12-03T21:59:00.000Z',
  } as Phone['tracking'];
  const fridays = {
    technicianId: 'tech-1',
    latitude: 29.9,
    longitude: -95.5,
    recordedAt: '2026-12-04T23:04:00.000Z',
    app: { connected: false, lastSeenAt: null },
  } as RosterEntry['position'];
  const lineOf = (phones: Phone[], positions: RosterEntry['position'][] = []) =>
    rosterLine(buildRoster(positions as never, [assignment], phones)[0]!, now);

  it('says when the phone was last in touch, and that it has given no position', () => {
    expect(lineOf([phone({ lastUsedAt: '2026-12-04T23:03:00.000Z', everSignedIn: true })])).toBe(
      'Phone last seen Fri 5:03 PM · no position reported',
    );
  });

  it('says the account has never signed in, and nothing more', () => {
    const roster = buildRoster([], [assignment], [phone({ lastUsedAt: null, everSignedIn: false })]);

    expect(rosterLine(roster[0]!, now)).toBe('Never signed in to the app');
    // Still offline: the line says why, it does not change what is true.
    expect(rosterPresence(roster[0]!, now)).toBe('OFFLINE');

    render(<TechnicianRoster entries={roster} onSelect={() => {}} selectedId={null} />);
    expect(screen.getByText('Never signed in to the app')).toBeInTheDocument();
    expect(screen.queryByText('No position reported')).not.toBeInTheDocument();
  });

  it('says when the phone was last in touch, before how old the position is', () => {
    expect(lineOf([phone({ lastUsedAt: '2026-12-04T23:03:00.000Z', everSignedIn: true })], [fridays])).toMatch(
      /^Phone last seen Fri 5:03 PM · position /,
    );
  });

  it('never says "never signed in" over a position: somebody who sent one has signed in', () => {
    const line = lineOf([phone({ lastUsedAt: null, everSignedIn: false })], [fridays]);

    expect(line).not.toMatch(/Never/);
    expect(line).not.toMatch(/No position reported/);
    // The age of the position, as the row read before.
    expect(line).toBe(lineOf([], [fridays]));
  });

  it('says there is no position after "App last open" too, when the phone has not said why', () => {
    // The app held a connection that morning and the phone never reported.
    expect(lineOf([phone({ lastSeenAt: '2026-12-08T15:47:00.000Z', everSignedIn: true })])).toBe(
      'App last open 9:47 AM · no position reported',
    );
  });

  it('does not add it when the phone has said why', () => {
    expect(lineOf([phone({ lastSeenAt: '2026-12-03T21:59:00.000Z', everSignedIn: true }, refusing)])).toBe(
      'App last open Thu 3:59 PM · the phone does not allow location',
    );
  });

  it('does not add it while the app is open', () => {
    expect(lineOf([phone({ connected: true, lastUsedAt: null, everSignedIn: false })])).toBe(
      'App open · no position yet',
    );
  });

  it('says only "No position reported" when the server could not read the sign-in records', () => {
    expect(lineOf([phone({})])).toBe('No position reported');
    // And for an account that has signed in somewhere with no phone session to date it by.
    expect(lineOf([phone({ lastUsedAt: null, everSignedIn: true })])).toBe('No position reported');
  });
});

/**
 * The office's map, 2026-12-08, three in the afternoon in Texas: "Phone last
 * seen Fri 5:0…", "Phone last seen 9:25 A…", "Phone last seen Nov 30…". The
 * line was right and cut: it had the 145 px left beside "3/9 done" in a 280 px
 * column, and needed 255 to 458. What it was cut at is the time it is there to
 * give.
 *
 * Whether it fits is the browser's to say, and was measured there. What is
 * held here is what makes it fit: the line is not cut, it can break after a
 * dot, and the count no longer stands beside it.
 */
describe('a row narrower than its line', () => {
  // Tuesday 2026-12-08, noon in Texas.
  const now = Date.parse('2026-12-08T18:00:00.000Z');
  beforeEach(() => {
    vi.useFakeTimers({ now, toFake: ['Date'] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  type Phone = NonNullable<Parameters<typeof buildRoster>[2]>[number];
  const assignment = { technicianId: 'tech-1', displayName: 'Amy Example', stops: [STOP, SECOND_STOP] };
  const lastSeenFriday: Phone = {
    technicianId: 'tech-1',
    displayName: 'Amy Example',
    app: { connected: false, lastSeenAt: null, lastUsedAt: '2026-12-04T23:03:00.000Z', everSignedIn: true },
    tracking: null,
  };
  const fridays = {
    technicianId: 'tech-1',
    latitude: 29.9,
    longitude: -95.5,
    recordedAt: '2026-12-04T23:04:00.000Z',
    app: { connected: false, lastSeenAt: null },
  } as RosterEntry['position'];
  const roster = () => buildRoster([fridays] as never, [assignment], [lastSeenFriday]);
  const show = () => {
    const entries = roster();
    const line = rosterLine(entries[0]!, now);
    render(<TechnicianRoster entries={entries} onSelect={() => {}} selectedId={null} />);
    return { line, shown: screen.getByTitle(line), row: screen.getByRole('button', { name: /Amy Example/ }) };
  };

  it('prints the whole line, the time and what follows it', () => {
    const { line, shown, row } = show();

    expect(line).toMatch(/^Phone last seen Fri 5:03 PM · position \d+ days ago$/);
    expect(shown).toHaveTextContent(line);
    expect(row).toHaveTextContent(line);
    // Cut to one line is what hid it: three dots where the time was.
    expect(shown.className).not.toMatch(/truncate|line-clamp|overflow-hidden|whitespace-nowrap/);
  });

  it('breaks after a dot: each part is one box, and the dot stays with the part before it', () => {
    const { line, shown } = show();
    const [first, second] = line.split(' · ');

    const boxes = [...shown.children];
    expect(boxes.map((box) => box.textContent)).toEqual([`${first}\u00a0·`, second]);
    for (const box of boxes) expect(box.className).toMatch(/\binline-block\b/);
    // Between the boxes, an ordinary space: where the line may break.
    expect(shown.textContent).toBe(`${first}\u00a0· ${second}`);
  });

  it('gives a line of one part as it is, with no dot', () => {
    const entries = buildRoster(
      [],
      [assignment],
      [{ ...lastSeenFriday, app: { connected: false, lastSeenAt: null, lastUsedAt: null, everSignedIn: false } }],
    );

    render(<TechnicianRoster entries={entries} onSelect={() => {}} selectedId={null} />);

    const shown = screen.getByTitle('Never signed in to the app');
    expect(shown.textContent).toBe('Never signed in to the app');
    expect(shown.children).toHaveLength(1);
  });

  it('puts the count beside the name, so the line under it has the row to itself', () => {
    const { shown } = show();

    const count = screen.getByText('2 stops');
    const nameLine = screen.getByText('Amy Example').parentElement!;
    expect(nameLine).toContainElement(count);
    expect(shown).not.toContainElement(count);
    // Under the name, not beside it: the two are one after the other in the same column.
    expect(nameLine.nextElementSibling).toBe(shown);
    expect(within(shown).queryByText('Amy Example')).not.toBeInTheDocument();
  });

  it('breaks after the property too, for somebody the trail puts at one', () => {
    render(
      <TechnicianRoster
        entries={roster()}
        onSelect={() => {}}
        selectedId="tech-1"
        timeline={timelineOf(
          projection({
            current: {
              placeId: 'building-2',
              inspectionIds: ['inspection-2'],
              arrivedAt: '2026-12-08T17:38:00.000Z',
              onSiteSeconds: 600,
              remainingSeconds: 1800,
            },
          }),
        )}
      />,
    );

    const at = screen.getByText(/^At 10276 Sample Green Ct/);
    expect(at.textContent).toBe('At 10276 Sample Green Ct\u00a0·');
    expect(at.className).toMatch(/\binline-block\b/);
    expect(at.parentElement).toHaveTextContent(/^At 10276 Sample Green Ct · Phone last seen Fri 5:03 PM · position/);
  });
});
