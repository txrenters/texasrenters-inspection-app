import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { toast } from 'sonner';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type * as RoadRoutes from '@/components/planning/road-routes';

import PlanningPage from './page';

const hooks = vi.hoisted(() => ({
  usePlanQuarters: vi.fn(),
  usePlanStops: vi.fn(),
  usePlanDays: vi.fn(),
  usePlanDayRoute: vi.fn(),
  usePlanRotation: vi.fn(),
  usePlanLateMoveOuts: vi.fn(),
  usePlanPackageChanges: vi.fn(),
  usePlanCoverage: vi.fn(),
  usePlanTechnicians: vi.fn(),
  usePlanningMutations: vi.fn(),
  useGroupFileOnServer: vi.fn(),
  useGroupTemplates: vi.fn(),
  useGroupTemplate: vi.fn(),
  usePlanNotBooked: vi.fn(),
  usePlanUnschedulePreview: vi.fn(),
  usePlanUnpublishPreview: vi.fn(),
  usePlanStartPreview: vi.fn(),
  usePlanPublishCheck: vi.fn(),
}));

vi.mock('@/lib/planning-queries', () => hooks);
vi.mock('@/lib/auth', () => ({ usePermissions: () => ({ has: () => true }) }));
/**
 * The crew's live positions, drawn over the quarter on the Groups tab.
 *
 * A real react-query hook, so without this the page cannot render at all here
 * -- there is no QueryClient in these tests, and every one of them fails on a
 * screen that has nothing to do with the map.
 */
vi.mock('@/lib/queries', () => ({ useTechnicianLocations: () => ({ data: [] }) }));
const url = vi.hoisted(() => ({ state: { quarter: '2026-4', tab: 'schedule', day: '', view: 'month', show: 'all' }, set: vi.fn() }));
vi.mock('@/lib/url-state', () => ({ useUrlState: () => [url.state, url.set] }));
// The maps load Google's script; the page around them is what is under test.
// The Days map hands each property's click back; a button per property stands in for its pin.
vi.mock('@/components/planning/plan-days-map', () => ({
  PlanDaysMap: ({
    groups,
    ungrouped,
    onRowClick,
    focusRow,
    frame,
  }: {
    groups: { rows: { rowNumber: number; address: string }[] }[];
    ungrouped: { rowNumber: number; address: string }[];
    onRowClick: (row: unknown) => void;
    focusRow?: number | null;
    frame: { points: unknown[]; zoom?: number };
  }) => {
    const rows = [...groups.flatMap((group) => group.rows), ...ungrouped];
    return (
      <div data-testid="plan-days-map">
        {rows.map((row) => (
          <button key={row.rowNumber} onClick={() => onRowClick(row)} type="button">
            Pin of {row.address}
          </button>
        ))}
        {/* What the map shows open, and what it goes to. */}
        <span>{`Details open: ${rows.find((row) => row.rowNumber === focusRow)?.address ?? 'none'}`}</span>
        <span>{`Framed: ${frame.points.length} ${frame.points.length === 1 ? 'point' : 'points'}${frame.zoom ? ` at zoom ${frame.zoom}` : ''}`}</span>
      </div>
    );
  },
}));
vi.mock('@/components/planning/group-file-map', () => ({ GroupFileMap: () => <div data-testid="group-file-map" /> }));
// No road routes under test: nothing here may call Mapbox, and the list falls back to the file's own figures.
vi.mock('@/components/planning/road-routes', async (importOriginal) => ({
  ...(await importOriginal<typeof RoadRoutes>()),
  useRoadRoutes: () => new Map(),
}));
vi.mock('@/components/planning/plan-attention-map', () => ({
  PlanAttentionMap: ({ stops, planned }: { stops: { id: string; attention: string | null }[]; planned: { id: string }[] }) => (
    <div data-testid="plan-attention-map">
      {stops.map((stop) => (
        <span key={stop.id}>{`${stop.id}: ${stop.attention}`}</span>
      ))}
      <span>{`planned behind: ${planned.map((stop) => stop.id).join(', ') || 'none'}`}</span>
    </div>
  ),
}));

const idle = { mutate: vi.fn(), isPending: false };
const build = { mutate: vi.fn(), isPending: false };

const PLAN = {
  jobberUnassigned: false,
  id: 'plan-1',
  quarterYear: 2026,
  quarterNumber: 4,
  quarterStartsOn: '2026-10-01T00:00:00.000Z',
  status: 'DRAFT',
  stopCount: 3,
  blockedCount: 0,
  publishedCount: 0,
  unverifiedEnrollmentCount: 0,
  generatedAt: '2026-09-16T10:00:00.000Z',
  publishedAt: null,
  lastError: null,
  officeDetailsImportedAt: '2026-09-16T10:05:00.000Z',
  hvacStopCount: 1,
  occupiedStopCount: 2,
  occupiedVisitMinutes: 30,
  hvacVisitMinutes: 45,
  maxOnSiteMinutes: 360,
  maxDriveMinutes: 90,
  minStopsPerDay: 9,
  maxStopsPerDay: 10,
  maxLegMinutes: 20,
  holidays: ['2026-11-26'],
  startsOn: null as string | null,
  crewTechnicianIds: [] as string[],
};

/** Who can be sent out: the crew first, in its order, then everyone else. */
const TECHNICIANS = [
  { id: 'tech-1', displayName: 'Moses Rivera', crewOrder: 1 },
  { id: 'tech-2', displayName: 'Kevin Grant', crewOrder: 2 },
  { id: 'tech-3', displayName: 'Emanuel Hall', crewOrder: 3 },
  { id: 'tech-4', displayName: 'Amy Wilson', crewOrder: null },
];

const stop = (id: string, overrides: Record<string, unknown> = {}) => ({
  id,
  sequence: Number(id.slice(1)),
  previousSequence: null,
  orderSource: 'PRIOR_QUARTER',
  zone: '1',
  latitude: 29.76,
  longitude: -95.37,
  scheduledOn: '2026-10-01T00:00:00.000Z',
  positionInDay: Number(id.slice(1)),
  assignedTechnicianId: 'tech-1',
  assignedTechnician: { id: 'tech-1', displayName: 'Moses Rivera' },
  unitResolution: 'NO_UNITS',
  status: 'PLANNED',
  blockedCode: null,
  blockedMessage: null,
  inspectionType: 'OCCUPIED',
  inspectionTypeReason: 'HVAC_PLAN_NOT_ADDED',
  inspectionTypeNeedsReview: false,
  inspectionTypeOverriddenAt: null,
  onSiteMinutes: 30,
  driveSecondsForecast: 600,
  officeDetails: 'Filter Change: 20x25x1 + Pest Control + Occupied Inspection',
  visitTitle: `${id} Any St - Zone 1 - Q4 2026 Tenant Benefit Package`,
  visitDetails: 'Filter Change: 20x25x1 + Pest Control + Occupied Inspection\n\nInstruction for completion',
  inspectionId: null,
  jobberVisitId: null,
  hvacFilterSizes: ['20x25x1'],
  scheduleOverriddenAt: null,
  technicianOverriddenAt: null,
  visitTitleOverriddenAt: null,
  visitDetailsOverriddenAt: null,
  onSiteMinutesOverriddenAt: null,
  unitOverriddenAt: null,
  previousTechnician: { id: 'tech-1', displayName: 'Moses Rivera' },
  propertywareUnit: null,
  buildingUnits: [],
  tenant: {
    leaseName: `Tenant of ${id}`,
    addressLine1: `${id} Any St`,
    city: 'Katy',
    state: 'TX',
    postalCode: '77494',
    managementPlan: 'Standard',
    hvacPlan: 'Not Completed',
    startDate: '2026-01-01T00:00:00.000Z',
    endDate: '2026-12-31T00:00:00.000Z',
    hvacFilterLocation: 'Hallway ceiling',
    hvacFilterSizes: ['20x25x1'],
    lastFilterDelivery: 'Q3 2026',
    lastHvacInspection: null,
    lastOccupiedInspection: 'Q3 2026',
  },
  ...overrides,
});

const DAY = {
  id: 'day-1',
  date: '2026-10-01T00:00:00.000Z',
  technicianId: 'tech-1',
  technician: { id: 'tech-1', displayName: 'Moses Rivera' },
  stopCount: 3,
  onSiteMinutes: 105,
  hvacStopCount: 1,
  totalDriveSeconds: 1200,
  totalDriveMeters: 14000,
  originKind: 'FIRST_STOP',
  durationSource: 'GOOGLE_TRAFFIC_AWARE',
  departureAssumedAt: '2026-10-01T14:00:00.000Z',
  stops: [
    { id: 's1', sequence: 1, positionInDay: 1, inspectionType: 'OCCUPIED', onSiteMinutes: 30, driveSecondsForecast: null, zone: '1', status: 'PLANNED', address: '1 Any St', city: 'Katy', latitude: 29.7, longitude: -95.7 },
    { id: 's2', sequence: 2, positionInDay: 2, inspectionType: 'HVAC', onSiteMinutes: 45, driveSecondsForecast: 600, zone: '1', status: 'PLANNED', address: '2 Any St', city: 'Katy', latitude: 29.71, longitude: -95.7 },
    { id: 's3', sequence: 3, positionInDay: 3, inspectionType: 'OCCUPIED', onSiteMinutes: 30, driveSecondsForecast: 600, zone: '1', status: 'PLANNED', address: '3 Any St', city: 'Katy', latitude: 29.72, longitude: -95.7 },
  ],
};

/** Publishing from the day the plan has: nothing to move. */
const START = {
  startsOn: '2026-10-01',
  useMondays: false,
  earliest: '2026-09-19',
  latest: '2026-12-31',
  days: 1,
  visits: 3,
  currentFirst: '2026-10-01',
  currentLast: '2026-10-01',
  first: '2026-10-01',
  last: '2026-10-01',
  moved: 0,
  gone: 0,
  kept: { moveOuts: 0, placedByHand: 0, booked: 0 },
  unfit: { days: 0, visits: 0 },
  latestStart: '2026-12-31',
  latestStartWithMondays: '2026-12-31',
  alreadyBooked: { days: 0, visits: 0 },
  withoutTechnician: { visits: 0, moved: 0 },
};

/** A plan that still matches the package. */
const CHECK = {
  planId: 'plan-1',
  builtAt: '2026-09-17T14:00:00.000Z',
  bookable: 3,
  joined: 0,
  left: { properties: 0, stopIds: [] as string[] },
  previousLease: 0,
};

function mount({
  plans = [PLAN],
  stops = [stop('s1'), stop('s2', { inspectionType: 'HVAC' }), stop('s3')],
  day = DAY as Record<string, unknown>,
  otherDays = [] as Record<string, unknown>[],
  editStop = idle as unknown,
  groupFile = null as unknown,
  templates = [] as unknown[],
  templateDetail = undefined as unknown,
  lateMoveOuts = { conflicts: [], jobberEditsPushed: true } as unknown,
  packageChanges = null as unknown,
  coverage = null as unknown,
  moveToMonday = idle as unknown,
  optimizeDay = idle as unknown,
  optimizeDays = idle as unknown,
  moveToDay = idle as unknown,
  unschedule = idle as unknown,
  addToQuarter = idle as unknown,
  unschedulePreview = { isLoading: false, data: undefined } as unknown,
  unpublish = idle as unknown,
  unpublishPreview = { isLoading: false, data: undefined } as unknown,
  startPreview = START as unknown,
  publishCheck = CHECK as unknown,
  publish = idle as unknown,
  moveStart = idle as unknown,
} = {}) {
  hooks.usePlanStartPreview.mockReturnValue({ isLoading: false, isFetching: false, isPlaceholderData: false, error: null, data: startPreview });
  hooks.usePlanPublishCheck.mockReturnValue({ isFetching: false, error: null, data: publishCheck });
  hooks.usePlanUnschedulePreview.mockReturnValue(unschedulePreview);
  hooks.usePlanUnpublishPreview.mockReturnValue(unpublishPreview);
  hooks.usePlanLateMoveOuts.mockReturnValue({ data: lateMoveOuts });
  hooks.usePlanPackageChanges.mockReturnValue({ isLoading: false, isError: false, data: packageChanges });
  hooks.usePlanCoverage.mockReturnValue({ isLoading: false, isError: false, data: coverage });
  hooks.useGroupFileOnServer.mockReturnValue({ data: groupFile, isSuccess: true, isFetching: false, isError: false });
  hooks.usePlanQuarters.mockReturnValue({ isLoading: false, isError: false, data: plans });
  hooks.usePlanStops.mockReturnValue({ isLoading: false, isError: false, data: stops });
  hooks.usePlanDays.mockReturnValue({ isLoading: false, isError: false, data: plans.length ? [day, ...otherDays] : [] });
  hooks.usePlanDayRoute.mockReturnValue({ isSuccess: true, data: { source: 'GOOGLE_TRAFFIC_AWARE', geometry: [[29.7, -95.7], [29.72, -95.7]], legs: [] } });
  hooks.usePlanRotation.mockReturnValue({
    isSuccess: true,
    data: {
      crew: [
        { technicianId: 'tech-1', displayName: 'Moses Rivera' },
        { technicianId: 'tech-2', displayName: 'Kevin Grant' },
        { technicianId: 'tech-3', displayName: 'Emanuel Hall' },
      ],
      zones: ['1', '2', '3', '4'],
      outOfReach: ['5'],
    },
  });
  hooks.usePlanTechnicians.mockReturnValue({ data: TECHNICIANS, isLoading: false });
  hooks.useGroupTemplates.mockReturnValue({ data: templates, isLoading: false });
  hooks.useGroupTemplate.mockReturnValue({ data: templateDetail, isLoading: false, isFetching: false, refetch: vi.fn() });
  hooks.usePlanNotBooked.mockReturnValue({ data: { buildingIds: ['building-1', 'building-2', 'building-3'] }, isLoading: false });
  hooks.usePlanningMutations.mockReturnValue({
    build,
    editStop,
    importOfficeDetails: idle,
    refreshFilterSizes: idle,
    setType: idle,
    exclude: idle,
    publish,
    moveStart,
    moveToMonday,
    optimizeDay,
    optimizeDays,
    moveToDay,
    unschedule,
    unpublish,
    addToQuarter,
  });
  return render(<PlanningPage />);
}

/** What the next read of the plan and its days comes back with, on a page already open. */
function answer({ plans = [PLAN], day = DAY }: { plans?: unknown[]; day?: Record<string, unknown> }) {
  hooks.usePlanQuarters.mockReturnValue({ isLoading: false, isError: false, data: plans });
  hooks.usePlanDays.mockReturnValue({ isLoading: false, isError: false, data: [day] });
}

/** Opens a menu as a pointer does: Radix opens on pointer-down, not on click. */
const openMenu = (name: string) =>
  fireEvent.pointerDown(screen.getByRole('button', { name }), { button: 0, pointerId: 1, pointerType: 'mouse' });

beforeEach(() => {
  vi.clearAllMocks();
  url.state = { quarter: '2026-4', tab: 'schedule', day: '', view: 'month', show: 'all' };
  // Saturday 19 September 2026 in Texas: Q4 may start from today to 16 October.
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-09-19T15:00:00.000Z'));
});

afterEach(() => {
  vi.useRealTimers();
});

describe('the benefit package plan page', () => {
  /**
   * The office (2026-09-30): "Load this file by default." The Groups tab that
   * opened it went on 2026-10-05; the server's file is in More, and is drawn in
   * place of the calendar until the office goes back to it.
   */
  it('shows the server’s groups file in place of the calendar when asked, and goes back to the calendar', () => {
    mount({
      groupFile: {
        fileName: 'groups.csv',
        csv: [
          'group,group_area,stop,address,latitude,longitude,group_size,group_drive_minutes,longest_hop_minutes,group_route_miles',
          '1,Katy,1,1 Main St,29.7,-95.4,10,72,16,30.5',
          '1,Katy,2,2 Main St,29.71,-95.41,10,72,16,30.5',
        ].join('\r\n'),
        modifiedAt: '2026-09-30T08:00:00.000Z',
      },
    });

    openMenu('More');
    fireEvent.click(screen.getByRole('menuitem', { name: 'Show the server’s groups file' }));

    expect(hooks.useGroupFileOnServer).toHaveBeenCalledWith(true);
    expect(screen.getByText('groups.csv')).toBeTruthy();
    expect(screen.getByText(/from the server’s data folder/)).toBeTruthy();
    expect(screen.getByText('10 properties · 72 min drive · 49.1 km')).toBeTruthy();
    expect(screen.getByText('long hop')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /Back to the quarter’s days/ }));
    expect(screen.queryByText(/from the server’s data folder/)).toBeNull();
    expect(screen.getByRole('region', { name: 'October 2026' })).toBeTruthy();
  });

  /** It names every tenant: a page that never shows it has no business asking for it. */
  it('does not ask the server for the groups file until somebody asks to see it', () => {
    mount();
    expect(hooks.useGroupFileOnServer).toHaveBeenCalledWith(false);
    expect(hooks.useGroupFileOnServer).not.toHaveBeenCalledWith(true);
  });

  it('says so when the server has no groups file', () => {
    mount({ groupFile: null });

    openMenu('More');
    fireEvent.click(screen.getByRole('menuitem', { name: 'Show the server’s groups file' }));

    expect(screen.getByText('The server has no groups file.')).toBeTruthy();
    expect(screen.getByRole('region', { name: 'October 2026' })).toBeTruthy();
  });

  it('offers to build a quarter that has no plan yet', () => {
    mount({ plans: [] });

    expect(screen.getByText('No plan for Q4 2026 yet')).toBeTruthy();
    expect(screen.getByRole('button', { name: /Build the Q4 2026 plan/ })).toBeTruthy();
  });

  /**
   * The office (2026-09-19): "before generating ... it should ask for the
   * technicians ... with check box we can select who", and the first day. Nothing
   * else: a form of visit minutes and closed days was confusing (2026-09-16).
   */
  it('asks who goes out and the first day before it builds a quarter, the crew ticked', () => {
    mount({ plans: [] });

    fireEvent.click(screen.getByRole('button', { name: /Build the Q4 2026 plan/ }));

    const dialog = screen.getByRole('dialog', { name: 'Build the Q4 2026 plan' });
    expect(build.mutate).not.toHaveBeenCalled();
    expect(within(dialog).getByRole('checkbox', { name: /Moses Rivera/ }).getAttribute('data-state')).toBe('checked');
    expect(within(dialog).getByRole('checkbox', { name: /Amy Wilson/ }).getAttribute('data-state')).toBe('unchecked');
    // Any day on the calendar (2026-12-19), opening on the quarter's own first -- and nothing else asked.
    expect(within(dialog).getByRole('button', { name: 'First visit day' }).textContent).toContain('October 1, 2026');
    expect(within(dialog).getByRole('button', { name: /15 days late · Oct 16/ })).toBeTruthy();
    expect(within(dialog).queryByText(/minutes a visit|closed days/i)).toBeNull();

    // Emanuel is off this quarter, and Amy is sent instead.
    fireEvent.click(within(dialog).getByRole('checkbox', { name: /Emanuel Hall/ }));
    fireEvent.click(within(dialog).getByRole('checkbox', { name: /Amy Wilson/ }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Build for 3 technicians' }));

    expect(build.mutate).toHaveBeenCalledWith(
      expect.objectContaining({
        year: 2026,
        quarter: 4,
        technicianIds: ['tech-1', 'tech-2', 'tech-4'],
        startsOn: '2026-10-01',
      }),
      expect.anything(),
    );
  });

  it('will not build for nobody', () => {
    mount({ plans: [] });

    fireEvent.click(screen.getByRole('button', { name: /Build the Q4 2026 plan/ }));
    const dialog = screen.getByRole('dialog');
    for (const name of [/Moses Rivera/, /Kevin Grant/, /Emanuel Hall/]) fireEvent.click(within(dialog).getByRole('checkbox', { name }));

    expect((within(dialog).getByRole('button', { name: 'Build for 0 technicians' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('rebuilds a draft for the technicians and the first day it was built for, unless changed', () => {
    mount({ plans: [{ ...PLAN, crewTechnicianIds: ['tech-1', 'tech-2'], startsOn: '2026-09-21T00:00:00.000Z' }] });

    fireEvent.click(screen.getByRole('button', { name: 'Rebuild' }));

    const dialog = screen.getByRole('dialog', { name: 'Rebuild Q4 2026' });
    expect(within(dialog).getByRole('checkbox', { name: /Emanuel Hall/ }).getAttribute('data-state')).toBe('unchecked');
    // The day it was built from is kept until another is chosen.
    expect(within(dialog).getByRole('button', { name: 'First visit day' }).textContent).toContain('September 21, 2026');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Rebuild for 2 technicians' }));

    expect(build.mutate).toHaveBeenCalledWith(
      expect.objectContaining({
        technicianIds: ['tech-1', 'tech-2'],
        startsOn: '2026-09-21',
      }),
      expect.anything(),
    );
    expect(screen.queryByRole('button', { name: 'Lay out days' })).toBeNull();
  });

  /**
   * 2026-09-30: "Lay published visits out again" never did anything. A rebuild
   * posts to /quarters, which never moved a published visit, so the box was a
   * promise the server did not keep. It stays out until the first Jobber visit
   * edit has been tried on one visit.
   */
  it('offers no way to move published visits on a rebuild, and never asks for it', () => {
    mount({ plans: [{ ...PLAN, status: 'PUBLISHED', crewTechnicianIds: ['tech-1'], startsOn: '2026-09-21T00:00:00.000Z' }] });

    fireEvent.click(screen.getByRole('button', { name: 'Rebuild' }));
    const dialog = screen.getByRole('dialog', { name: 'Rebuild Q4 2026' });
    expect(within(dialog).queryByRole('checkbox', { name: /published visits/i })).toBeNull();
    expect(within(dialog).queryByText(/Visits already published/)).toBeNull();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Rebuild for 1 technician' }));

    expect(build.mutate).toHaveBeenCalledTimes(1);
    expect(build.mutate.mock.calls[0]![0]).not.toHaveProperty('movePublishedVisits');
  });

  /**
   * The control that actually moves the number of days in a quarter.
   *
   * Measured on the office's own Q4: at ten a day, 41 of 47 days come out
   * exactly full at a five-minute median hop. The grouping radius never did
   * this -- days are chained from nearest neighbours up to the leg limit, and
   * the limit already reaches about eleven kilometres.
   */
  it('builds days of the size the office picks, at both ends', () => {
    mount({ plans: [] });

    fireEvent.click(screen.getByRole('button', { name: /Build the Q4 2026 plan/ }));
    const dialog = screen.getByRole('dialog');
    fireEvent.click(within(dialog).getByRole('radio', { name: /10 a day/ }));
    fireEvent.click(within(dialog).getByRole('button', { name: /Build for 3 technicians/ }));

    // Both ends, so the planner fills to ten rather than stopping at its own
    // nine and treating ten as a ceiling it need not reach.
    expect(build.mutate).toHaveBeenCalledWith(
      expect.objectContaining({ minStopsPerDay: 10 }),
      expect.anything(),
    );
  });

  /** The office works zones 1 to 4; zone 5 is not part of the benefit package at all (2026-10-02). */
  it('leaves out the zones the office unticks', () => {
    mount({ plans: [] });

    fireEvent.click(screen.getByRole('button', { name: /Build the Q4 2026 plan/ }));
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).queryByRole('checkbox', { name: 'Zone 5' })).toBeNull();
    fireEvent.click(within(dialog).getByRole('checkbox', { name: 'Zone 4' }));
    fireEvent.click(within(dialog).getByRole('button', { name: /Build for 3 technicians/ }));

    expect(build.mutate).toHaveBeenCalledWith(
      expect.objectContaining({ excludedZones: ['4'] }),
      expect.anything(),
    );
  });

  it('leaves every zone in when none is unticked', () => {
    mount({ plans: [] });

    fireEvent.click(screen.getByRole('button', { name: /Build the Q4 2026 plan/ }));
    fireEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', { name: /Build for 3 technicians/ }),
    );

    expect(build.mutate).toHaveBeenCalledWith(
      expect.objectContaining({ excludedZones: [] }),
      expect.anything(),
    );
  });

  /**
   * The office (2026-09-29): a checkbox so a published quarter lands in Jobber's
   * Unassigned list. Q4 is grouped for one technician, so every visit Jobber
   * receives lands on Moses, and the office would rather hand them out itself.
   */
  /**
   * The office, 2026-09-29: "I already checked that send the visit out
   * unassigned but I still can't rebuild it cause it still requires me to pick
   * one technician". Sent out unassigned, nobody has the visits, so nobody is
   * chosen.
   */
  it('builds a quarter sent out unassigned with nobody chosen', () => {
    mount({ plans: [] });

    fireEvent.click(screen.getByRole('button', { name: /Build the Q4 2026 plan/ }));
    const dialog = screen.getByRole('dialog');
    fireEvent.click(within(dialog).getByRole('checkbox', { name: /Send the visits out unassigned/ }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Build unassigned' }));

    expect(build.mutate).toHaveBeenCalledWith(
      expect.objectContaining({ jobberUnassigned: true, technicianIds: [] }),
      expect.anything(),
    );
  });

  it('assigns by default, so a plan built without a thought behaves as it always did', () => {
    mount({ plans: [] });

    fireEvent.click(screen.getByRole('button', { name: /Build the Q4 2026 plan/ }));
    const dialog = screen.getByRole('dialog');
    expect(
      within(dialog)
        .getByRole('checkbox', { name: /Send the visits out unassigned/ })
        .getAttribute('data-state'),
    ).toBe('unchecked');
  });

  it('opens a rebuild on the answer the plan already carries', () => {
    // The trap this exists for: opening unticked on a plan published unassigned
    // and silently reassigning the whole quarter on the next rebuild.
    mount({ plans: [{ ...PLAN, jobberUnassigned: true }] });

    fireEvent.click(screen.getByRole('button', { name: 'Rebuild' }));
    const dialog = screen.getByRole('dialog', { name: 'Rebuild Q4 2026' });
    expect(
      within(dialog)
        .getByRole('checkbox', { name: /Send the visits out unassigned/ })
        .getAttribute('data-state'),
    ).toBe('checked');
  });

  it('lets a rebuild turn it back off', () => {
    // `false` is an answer, not an absence. A coordinator who unticks it must
    // not have the plan's own `true` win.
    mount({ plans: [{ ...PLAN, jobberUnassigned: true }] });

    fireEvent.click(screen.getByRole('button', { name: 'Rebuild' }));
    const dialog = screen.getByRole('dialog', { name: 'Rebuild Q4 2026' });
    fireEvent.click(within(dialog).getByRole('checkbox', { name: /Send the visits out unassigned/ }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Rebuild for 3 technicians' }));

    expect(build.mutate).toHaveBeenCalledWith(
      expect.objectContaining({ jobberUnassigned: false }),
      expect.anything(),
    );
  });

  it('says nobody gets the visits, here or in Jobber, and asks for nobody', () => {
    mount({ plans: [] });

    fireEvent.click(screen.getByRole('button', { name: /Build the Q4 2026 plan/ }));
    const dialog = screen.getByRole('dialog');
    fireEvent.click(within(dialog).getByRole('checkbox', { name: /Send the visits out unassigned/ }));

    expect(within(dialog).getByText(/Nobody gets them/)).toBeTruthy();
    expect(within(dialog).getByText(/Nobody to choose: the visits go out unassigned/)).toBeTruthy();
    // The people are not offered: choosing one would say somebody has the visits.
    expect(within(dialog).queryByRole('checkbox', { name: /Moses/ })).toBeNull();
  });

  /** There is nothing published to move on a quarter that has never been built. */
  it('does not offer to move published visits on a first build', () => {
    mount({ plans: [] });

    fireEvent.click(screen.getByRole('button', { name: /Build the Q4 2026 plan/ }));

    expect(
      within(screen.getByRole('dialog')).queryByRole('checkbox', {
        name: /Lay published visits out again/,
      }),
    ).toBeNull();
  });

  /**
   * The office's own grouping (2026-09-30): a template made in the Group maker
   * is offered beside the planner's own, which stays the default.
   */
  describe('grouping', () => {
    const TEMPLATE = {
      id: '6f0c1d2e-0000-4000-8000-000000000001',
      name: 'Outside in',
      isActive: true,
      minutesPerProperty: 30,
      revision: 4,
      archivedAt: null,
      createdAt: '2026-09-30T12:00:00.000Z',
      updatedAt: '2026-09-30T12:00:00.000Z',
      updatedBy: null,
      groupCount: 39,
      propertyCount: 393,
    };

    it('builds with the planner’s own grouping unless a template is chosen, and says nothing of templates then', () => {
      mount({ plans: [], templates: [TEMPLATE] });

      fireEvent.click(screen.getByRole('button', { name: /Build the Q4 2026 plan/ }));
      const dialog = screen.getByRole('dialog');
      expect((within(dialog).getByRole('radio', { name: /The planner’s own grouping/ }) as HTMLInputElement).checked).toBe(true);
      expect(within(dialog).getByText(/39 groups · 393 properties/)).toBeTruthy();
      fireEvent.click(within(dialog).getByRole('button', { name: /^Build for/ }));

      expect(build.mutate.mock.calls[0][0]).not.toHaveProperty('groupTemplateId');
    });

    it('builds from a template when it is chosen', () => {
      mount({ plans: [], templates: [TEMPLATE] });

      fireEvent.click(screen.getByRole('button', { name: /Build the Q4 2026 plan/ }));
      const dialog = screen.getByRole('dialog');
      fireEvent.click(within(dialog).getByRole('radio', { name: /Outside in · active/ }));
      fireEvent.click(within(dialog).getByRole('button', { name: /^Build for/ }));

      expect(build.mutate).toHaveBeenCalledWith(expect.objectContaining({ groupTemplateId: TEMPLATE.id }), expect.anything());
    });

    it('rebuilds with the template the quarter was built from, and can go back to the planner’s own', () => {
      const plan = {
        ...PLAN,
        groupTemplateId: TEMPLATE.id,
        groupTemplateRevision: 3,
        groupTemplate: { id: TEMPLATE.id, name: TEMPLATE.name, revision: 4, archivedAt: null },
      };
      mount({ plans: [plan], templates: [TEMPLATE] });

      fireEvent.click(screen.getByRole('button', { name: 'Rebuild' }));
      let dialog = screen.getByRole('dialog', { name: 'Rebuild Q4 2026' });
      expect((within(dialog).getByRole('radio', { name: /Outside in/ }) as HTMLInputElement).checked).toBe(true);
      // Saved since the quarter was built from it.
      expect(within(dialog).getByText(/has been saved since this quarter was built/)).toBeTruthy();
      fireEvent.click(within(dialog).getByRole('button', { name: /^Rebuild for/ }));
      expect(build.mutate.mock.calls[0][0]).toMatchObject({ groupTemplateId: TEMPLATE.id });

      fireEvent.click(screen.getByRole('button', { name: 'Rebuild' }));
      dialog = screen.getByRole('dialog', { name: 'Rebuild Q4 2026' });
      fireEvent.click(within(dialog).getByRole('radio', { name: /The planner’s own grouping/ }));
      fireEvent.click(within(dialog).getByRole('button', { name: /^Rebuild for/ }));
      expect(build.mutate.mock.calls[1][0]).toMatchObject({ groupTemplateId: null });
    });

    /** The office (2026-12-24): "make a calendar on the rebuild where we can manually click the dates for the groups". */
    it('rebuilds with a date clicked for a group, and says which groups could not have theirs', () => {
      const plan = {
        ...PLAN,
        groupTemplateId: TEMPLATE.id,
        groupTemplateRevision: 4,
        groupTemplate: { id: TEMPLATE.id, name: TEMPLATE.name, revision: 4, archivedAt: null },
        groupDates: [{ groupId: 'group-2', date: '2026-10-07' }],
      };
      const groups = [1, 2, 3].map((position) => ({
        id: `group-${position}`,
        position,
        name: `Group ${position}`,
        color: '#3366cc',
        target: 9,
        buildingIds: [`building-${position}`],
      }));
      mount({ plans: [plan], templates: [TEMPLATE], templateDetail: { ...TEMPLATE, groups } });

      fireEvent.click(screen.getByRole('button', { name: 'Rebuild' }));
      const dialog = screen.getByRole('dialog', { name: 'Rebuild Q4 2026' });
      // The one the plan has shows as chosen.
      expect(within(dialog).getByRole('button', { name: 'Group 2: Wednesday, October 7, the date chosen for it' })).toBeTruthy();
      fireEvent.click(within(dialog).getByRole('button', { name: /^Group 3: / }));
      fireEvent.click(within(dialog).getByRole('button', { name: 'Put Group 3 on Friday, October 9' }));
      fireEvent.click(within(dialog).getByRole('button', { name: /^Rebuild for/ }));

      expect(build.mutate.mock.calls[0][0]).toMatchObject({
        groupTemplateId: TEMPLATE.id,
        groupDates: [
          { groupId: 'group-2', date: '2026-10-07' },
          { groupId: 'group-3', date: '2026-10-09' },
        ],
      });

      const success = vi.spyOn(toast, 'success').mockReturnValue('id');
      const template = { id: TEMPLATE.id, name: TEMPLATE.name, revision: 4, days: 3, notInTemplate: 0 };
      const routing = { placed: 27, unplaced: [], days: 3 };
      act(() =>
        build.mutate.mock.calls[0][1].onSuccess({
          routing: { ...routing, template: { ...template, offDate: [{ position: 3, name: 'Group 3', chosen: '2026-10-09', date: '2026-10-13' }] } },
        }),
      );
      expect(success.mock.calls[0]![1]!.description).toMatch(/Not on the date chosen: group 3 \(Oct 9\) went to Oct 13\.$/);
      // From a server older than the question, nothing is said of it.
      act(() => build.mutate.mock.calls[0][1].onSuccess({ routing: { ...routing, template } }));
      expect(success.mock.calls[1]![1]!.description).not.toMatch(/date chosen/);
      success.mockRestore();
    });

    it('does not rebuild quietly from a template that has been archived', () => {
      const plan = {
        ...PLAN,
        groupTemplateId: TEMPLATE.id,
        groupTemplate: { id: TEMPLATE.id, name: TEMPLATE.name, revision: 4, archivedAt: '2026-10-01T00:00:00.000Z' },
      };
      mount({ plans: [plan], templates: [{ ...TEMPLATE, archivedAt: '2026-10-01T00:00:00.000Z' }] });

      fireEvent.click(screen.getByRole('button', { name: 'Rebuild' }));
      const dialog = screen.getByRole('dialog', { name: 'Rebuild Q4 2026' });
      expect(within(dialog).getByText(/which has since been archived/)).toBeTruthy();
      expect((within(dialog).getByRole('radio', { name: /The planner’s own grouping/ }) as HTMLInputElement).checked).toBe(true);
      expect(within(dialog).queryByRole('radio', { name: /Outside in/ })).toBeNull();
    });
  });

  /** The office (2026-09-19): "the +-15 days if we will apply the +15 or -15 or on time quarter schedule". */
  it('builds from fifteen days before the quarter when that is chosen', () => {
    vi.setSystemTime(new Date('2026-09-10T15:00:00.000Z'));
    mount({ plans: [] });

    fireEvent.click(screen.getByRole('button', { name: /Build the Q4 2026 plan/ }));
    const dialog = screen.getByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: /15 days early/ }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Build for 3 technicians' }));

    expect(build.mutate).toHaveBeenCalledWith(
      expect.objectContaining({ startsOn: '2026-09-16' }),
      expect.anything(),
    );
  });

  /** A build takes minutes (244 s for Q4 2026); a spinner alone read as a hung page. */
  it('says a build takes a few minutes while it runs, in the toast its result replaces', () => {
    const loading = vi.spyOn(toast, 'loading');
    mount();

    fireEvent.click(screen.getByRole('button', { name: 'Rebuild' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Rebuild for 3 technicians' }));

    expect(loading).toHaveBeenCalledWith('Building Q4 2026', {
      id: 'plan-build-2026-4',
      description: expect.stringContaining('takes a few minutes'),
    });
    const [, handlers] = build.mutate.mock.calls.at(-1)! as [unknown, { onError: (error: Error) => void }];
    const error = vi.spyOn(toast, 'error');
    handlers.onError(new Error('The Q4 2026 plan is already being built, since 1:48 PM Central.'));
    expect(error).toHaveBeenCalledWith('Q4 2026 could not be planned', {
      id: 'plan-build-2026-4',
      description: 'The Q4 2026 plan is already being built, since 1:48 PM Central.',
    });
  });

  /**
   * A quarter's filter sizes are frozen when it is built, so a size the office
   * fills into Propertyware afterwards never reaches the visit on its own. On
   * 2026-09-22 the office asked why 131 of Q4's visits still said "Update
   * filter sizes"; this button is the answer, and the count of properties
   * Propertyware still holds no size for is the other half of it -- no refresh
   * can invent those, and naming them is what lets the office fix the source.
   */
  it('re-reads the filter sizes, and names the properties Propertyware holds none for', () => {
    const warning = vi.spyOn(toast, 'warning');
    const success = vi.spyOn(toast, 'success');
    mount();

    openMenu('More');
    fireEvent.click(screen.getByRole('menuitem', { name: 'Refresh filter sizes' }));

    const [planId, handlers] = idle.mutate.mock.calls.at(-1)! as [
      string,
      { onSuccess: (result: unknown) => void },
    ];
    expect(planId).toBe('plan-1');
    handlers.onSuccess({
      planId: 'plan-1',
      stops: 429,
      updated: 12,
      detailsRewritten: 12,
      jobberQueued: 9,
      keptOverridden: 0,
      stillMissing: [{ stopId: 's1', tenancyId: 't1', address: '6417 Del Ejemplo Dr' }],
    });

    expect(success).toHaveBeenCalledWith(
      '12 visits took new filter sizes',
      expect.objectContaining({ description: expect.stringContaining('9 sent on to Jobber') }),
    );
    expect(warning).toHaveBeenCalledWith(
      '1 property has no filter size in Propertyware',
      expect.objectContaining({ action: expect.objectContaining({ label: 'Copy addresses' }) }),
    );
  });

  /** The office (2026-10-05): the calendar beside the map, as Jobber's schedule, and the day picked drawn on it. */
  it('shows the plan as a calendar, and picks a day clicked there for the map beside it', () => {
    mount();

    expect(screen.getByTestId('plan-days-map')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /^Thursday, October 1: Moses Rivera, 3 visits/ }));

    expect(url.set).toHaveBeenCalledWith({ day: 'day-1' });
  });

  it('switches the calendar to a week or a day, and opens a date’s day from its number', () => {
    mount();

    fireEvent.click(screen.getByRole('button', { name: 'Week' }));
    expect(url.set).toHaveBeenCalledWith({ view: 'week' });
    fireEvent.click(screen.getByRole('button', { name: 'Open Thursday, October 1' }));
    expect(url.set).toHaveBeenCalledWith({ view: 'day' });
  });

  /**
   * The office (2026-10-06), on a quarter that starts in December: "the Today
   * button is not functioning ... it's just disabled". It is always there, and
   * from a quarter whose calendar does not reach today it opens the one that does.
   */
  it('opens the quarter today is in from Today, when this quarter’s calendar does not reach it', () => {
    // Saturday 19 September: the third quarter, and before Q4's first day.
    mount();

    const today = screen.getByRole('button', { name: 'Today' }) as HTMLButtonElement;
    expect(today.disabled).toBe(false);
    fireEvent.click(today);

    expect(url.set).toHaveBeenCalledWith({ quarter: '2026-3', day: '' });
  });

  it('goes to today on a quarter whose calendar reaches it, a weekend going on to the Monday', () => {
    // Q4 started early, on 17 September: Saturday the 19th is in its calendar.
    mount({ plans: [{ ...PLAN, startsOn: '2026-09-17T00:00:00.000Z' }] });
    expect(screen.getByRole('button', { name: 'October 2026: choose a month' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Today' }));

    expect(screen.getByRole('button', { name: 'September 2026: choose a month' })).toBeTruthy();
    expect(url.set).not.toHaveBeenCalledWith(expect.objectContaining({ quarter: expect.anything() }));
  });

  it('picks today’s first technician-day from Today, so the map shows today’s route', () => {
    vi.setSystemTime(new Date('2026-10-01T15:00:00.000Z'));
    url.state = { quarter: '2026-4', tab: 'schedule', day: 'day-2', view: 'month', show: 'all' };
    mount({ otherDays: [{ ...DAY, id: 'day-2', date: '2026-10-02T00:00:00.000Z', stops: [] }] });

    fireEvent.click(screen.getByRole('button', { name: 'Today' }));

    expect(url.set).toHaveBeenCalledWith({ day: 'day-1' });
  });

  /**
   * The office (2026-10-06): "if we click the property from the calendar
   * schedule it should show ... the hover effect details ... it will zoom it in
   * just like the other map".
   */
  it('puts the map on a property clicked in the week, with its details open, and back on the day from its technician', () => {
    url.state = { quarter: '2026-4', tab: 'schedule', day: '', view: 'week', show: 'all' };
    mount();
    const map = screen.getByTestId('plan-days-map');
    expect(within(map).getByText('Details open: none')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /^2 Any St, hvac, on Moses Rivera’s day$/ }));

    expect(within(map).getByText('Details open: s2 Any St')).toBeTruthy();
    expect(within(map).getByText('Framed: 1 point at zoom 18')).toBeTruthy();
    expect(screen.getByRole('button', { name: /^2 Any St,/ }).getAttribute('aria-current')).toBe('true');

    // The technician's day, picked again: the whole day, nothing open.
    fireEvent.click(screen.getByRole('button', { name: /^Thursday, October 1: Moses Rivera, 3 visits/ }));
    expect(within(map).getByText('Details open: none')).toBeTruthy();
    expect(within(map).queryByText(/^Framed: 1 point/)).toBeNull();
  });

  it('shows the map again for a property clicked while it was hidden', () => {
    url.state = { quarter: '2026-4', tab: 'schedule', day: '', view: 'day', show: 'all' };
    mount();

    fireEvent.click(screen.getByRole('button', { name: 'Hide the map' }));
    expect(screen.queryByTestId('plan-days-map')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /^3 Any St, occupied, on Moses Rivera’s day$/ }));

    expect(within(screen.getByTestId('plan-days-map')).getByText('Details open: s3 Any St')).toBeTruthy();
  });

  /** The office (2026-10-05): the paragraph and the strip of rules above every plan were noise. */
  it('keeps the rules and the quarter’s facts behind the ⓘ, in plain words', () => {
    mount();

    expect(screen.queryByText(/Building asks who goes out/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'How days are built' }));
    // No day is counted outside the rules any more (the office, 2026-10-17), so there is nothing to explain.
    expect(screen.queryByText(/outside the rules/)).toBeNull();

    // The quarter's holidays and New Year's Eve, found by the planner rather than typed in.
    expect(screen.getByText('Oct 12, Nov 11, Nov 26, Dec 25, Dec 31')).toBeTruthy();
    expect(screen.getByText("Oct 1, the quarter's first day")).toBeTruthy();
    // Days of nine, room for the office's own, and no drive over twenty minutes between properties (2026-09-19).
    expect(screen.getByText('9 visits a day, up to 10 where the properties are within 5 minutes of each other.')).toBeTruthy();
    expect(screen.getByText('Never more than 20 minutes from one property to the next.')).toBeTruthy();
    // How far the office may be from a zone is not a limit on a day.
    expect(screen.queryByText(/90 min/)).toBeNull();
    expect(screen.queryByText(/360/)).toBeNull();
    // Thanksgiving is on the plan as well, and is a holiday rather than another closed day.
    expect(screen.queryByText('Also closed')).toBeNull();
  });

  it('shows a day against the office’s limits, with its clock', async () => {
    mount();

    const day = screen.getByRole('region', { name: /Thursday, October 1, Moses Rivera/ });
    expect(within(day).getByText('1 hr 45 min of 6 hr')).toBeTruthy();
    expect(within(day).getByText(/20 min between properties/)).toBeTruthy();
    // Nine o'clock at the first property, then ten minutes' drive to each of the next.
    expect(within(day).getByText('9:00 AM – 9:30 AM')).toBeTruthy();
    expect(within(day).getByText('9:40 AM – 10:25 AM')).toBeTruthy();
    expect(within(day).getByText('HVAC inspection')).toBeTruthy();
    // Loaded after the page, as the real map is.
    expect(await screen.findByTestId('plan-days-map')).toBeTruthy();
  });

  /**
   * The office (2026-09-17): TBPs are done around move-outs. A move-out is on the
   * day of whoever it is assigned to (2026-10-01), so one reassigned since is no
   * longer the day's: a rebuild places it again.
   */
  it('shows the move-out a day is built around, and asks for a rebuild once it is somebody else’s', () => {
    mount({
      day: {
        ...DAY,
        onSiteMinutes: 165,
        stops: DAY.stops.map((stop, index) => ({ ...stop, positionInDay: index === 0 ? 1 : index + 2 })),
        anchors: [
          {
            id: 'anchor-1',
            inspectionId: 'insp-9',
            kind: 'MOVE_OUT',
            positionInDay: 2,
            onSiteMinutes: 60,
            driveSecondsForecast: 600,
            address: '9 Move Out Ln',
            city: 'Katy',
            latitude: 29.705,
            longitude: -95.7,
            assignedTechnician: { id: 'amy', displayName: 'Amy Wilson' },
            scheduledOn: '2026-10-01',
            cancelled: false,
          },
        ],
      },
    });

    const day = screen.getByRole('region', { name: /Thursday, October 1, Moses Rivera/ });
    expect(within(day).getByRole('link', { name: '9 Move Out Ln' }).getAttribute('href')).toBe('/inspections/insp-9');
    expect(within(day).getByText('Move-out')).toBeTruthy();
    expect(within(day).getByText('Now Amy Wilson’s · rebuild')).toBeTruthy();
    // Ten minutes from the first property, and an hour there.
    expect(within(day).getByText('9:40 AM – 10:40 AM')).toBeTruthy();
    expect(screen.getByText('1 move-out to check')).toBeTruthy();
  });

  /** The office (2026-09-18): a move-in is on the day of the crew member it is booked for. */
  it('shows a move-in a day is built around, and asks nothing of it while it is still that technician’s', () => {
    mount({
      day: {
        ...DAY,
        onSiteMinutes: 165,
        stops: DAY.stops.map((stop, index) => ({ ...stop, positionInDay: index === 0 ? 1 : index + 2 })),
        anchors: [
          {
            id: 'anchor-2',
            inspectionId: 'insp-10',
            kind: 'MOVE_IN',
            positionInDay: 2,
            onSiteMinutes: 60,
            driveSecondsForecast: 600,
            address: '10 Move In Ct',
            city: 'Katy',
            latitude: 29.705,
            longitude: -95.7,
            assignedTechnician: { id: DAY.technician.id, displayName: DAY.technician.displayName },
            scheduledOn: '2026-10-01',
            cancelled: false,
          },
        ],
      },
    });

    const day = screen.getByRole('region', { name: /Thursday, October 1, Moses Rivera/ });
    expect(within(day).getByText('Move-in')).toBeTruthy();
    expect(within(day).getByRole('link', { name: '10 Move In Ct' }).getAttribute('href')).toBe('/inspections/insp-10');
    expect(screen.queryByText(/to check$/)).toBeNull();
  });

  /**
   * The office (2026-09-20): "let's not make the needs attention as blocker for
   * publishing the TBP ... those needs to an attention should be reflected also
   * into the unscheduled appointment".
   */
  it('publishes while visits still need attention, and says where the ones with no day go', () => {
    mount({
      stops: [
        stop('s1'),
        stop('s2', {
          status: 'BLOCKED',
          blockedCode: 'NOT_PLACED',
          blockedMessage: 'No day has room.',
          scheduledOn: null,
          assignedTechnicianId: null,
          assignedTechnician: null,
        }),
      ],
    });

    const publish = screen.getByRole('button', { name: 'Publish' }) as HTMLButtonElement;
    expect(publish.disabled).toBe(false);
    fireEvent.click(publish);
    expect(screen.getByRole('button', { name: /Publish 1 inspections and 1 unscheduled/ })).toBeTruthy();
    expect(screen.getByText(/go to Jobber with no day on them/)).toBeTruthy();
  });

  /**
   * The office (2026-12-19): "we should have an option if we want to publish
   * this TBP, we should have a full control to the date".
   */
  describe('publishing from another day', () => {
    const later = { ...START, startsOn: '2026-10-06', first: '2026-10-06', last: '2026-10-06', moved: 1 };
    const start = { planId: 'plan-1', startsOn: '2026-10-06', useMondays: false };
    const openPublish = (props: Parameters<typeof mount>[0]) => {
      mount(props);
      fireEvent.click(screen.getByRole('button', { name: 'Publish' }));
      return screen.getByRole('dialog', { name: 'Publish Q4 2026?' });
    };

    it('moves the days first, and books them only once they have moved', () => {
      const moveStart = { mutate: vi.fn(), isPending: false };
      const publish = { mutate: vi.fn(), isPending: false };
      const dialog = openPublish({ startPreview: later, moveStart, publish });

      fireEvent.click(within(dialog).getByRole('button', { name: 'Publish 3 inspections' }));

      expect(moveStart.mutate).toHaveBeenCalledWith(start, expect.anything());
      expect(publish.mutate).not.toHaveBeenCalled();
      moveStart.mutate.mock.calls[0]![1].onSuccess({ planId: 'plan-1', moved: 1, days: 1, visits: 3, first: '2026-10-06', last: '2026-10-06' });
      expect(publish.mutate).toHaveBeenCalledWith('plan-1', expect.anything());
    });

    it('books nothing when the days could not be moved, and says why', () => {
      const error = vi.spyOn(toast, 'error');
      const moveStart = { mutate: vi.fn(), isPending: false };
      const publish = { mutate: vi.fn(), isPending: false };
      const dialog = openPublish({ startPreview: later, moveStart, publish });

      fireEvent.click(within(dialog).getByRole('button', { name: 'Publish 3 inspections' }));
      moveStart.mutate.mock.calls[0]![1].onError(new Error('This plan was changed while its days were being moved.'));

      expect(publish.mutate).not.toHaveBeenCalled();
      expect(error).toHaveBeenCalledWith('Q4 2026 was not published: its days could not be moved', {
        description: 'This plan was changed while its days were being moved.',
      });
    });

    /** Only a visit with no technician was on a day gone by, or only the Mondays changed: no day to count. */
    it('says the days stayed when none of them had to move', () => {
      const success = vi.spyOn(toast, 'success');
      const moveStart = { mutate: vi.fn(), isPending: false };
      const dialog = openPublish({ startPreview: later, moveStart });

      fireEvent.click(within(dialog).getByRole('button', { name: 'Move the days only' }));
      act(() =>
        moveStart.mutate.mock.calls[0]![1].onSuccess({ planId: 'plan-1', moved: 0, days: 1, visits: 3, first: '2026-10-06', last: '2026-10-06' }),
      );

      expect(success).toHaveBeenCalledWith('Q4 2026 starts Oct 6', {
        description: 'Each technician’s days stay where they were. Nothing was published.',
      });
    });

    it('moves the days alone when that is all that is asked', () => {
      const success = vi.spyOn(toast, 'success');
      const moveStart = { mutate: vi.fn(), isPending: false };
      const publish = { mutate: vi.fn(), isPending: false };
      const dialog = openPublish({ startPreview: later, moveStart, publish });

      fireEvent.click(within(dialog).getByRole('button', { name: 'Move the days only' }));
      act(() =>
        moveStart.mutate.mock.calls[0]![1].onSuccess({ planId: 'plan-1', moved: 1, days: 1, visits: 3, first: '2026-10-06', last: '2026-10-06' }),
      );

      expect(moveStart.mutate).toHaveBeenCalledWith(start, expect.anything());
      expect(publish.mutate).not.toHaveBeenCalled();
      expect(success).toHaveBeenCalledWith('Q4 2026 starts Oct 6', { description: '1 day moved, the last to Oct 6. Nothing was published.' });
      expect(screen.queryByRole('dialog')).toBeNull();
    });

    /** The office (2026-12-23): 406 in the Group maker, 397 to publish. */
    describe('once the package has changed', () => {
      const publishCheck = { ...CHECK, bookable: 2, joined: 1, left: { properties: 1, stopIds: ['s2'] } };

      it('books the visits still in it, and says how many were not', () => {
        const success = vi.spyOn(toast, 'success');
        const publish = { mutate: vi.fn(), isPending: false };
        const dialog = openPublish({ publishCheck, publish });

        fireEvent.click(within(dialog).getByRole('button', { name: 'Publish 2 inspections' }));
        act(() =>
          publish.mutate.mock.calls[0]![1].onSuccess({
            planId: 'plan-1', published: 2, adopted: 0, unscheduled: 0, waiting: 0, leftPackage: 1, failed: 0, status: 'PUBLISHED',
          }),
        );

        expect(success).toHaveBeenCalledWith('2 inspections created for Q4 2026', {
          description: '1 visit was not booked: its property is no longer in the benefit package.',
        });
      });

      it('opens the rebuild in its place', () => {
        const dialog = openPublish({ publishCheck });

        fireEvent.click(within(dialog).getByRole('button', { name: 'Rebuild' }));

        expect(screen.queryByRole('dialog', { name: 'Publish Q4 2026?' })).toBeNull();
        expect(screen.getByRole('dialog', { name: /Rebuild Q4 2026/ })).toBeTruthy();
      });
    });

    /** "Publish the rest" books these too, and the button used to say 3 of the 5. */
    it('counts a visit given a day since, and one that failed before', () => {
      mount({
        plans: [{ ...PLAN, status: 'PUBLISH_FAILED' }],
        stops: [
          stop('s1'),
          stop('s2'),
          stop('s3'),
          stop('redated', { status: 'UNSCHEDULED' }),
          stop('failed', { status: 'FAILED' }),
          stop('failed-no-day', { status: 'FAILED', scheduledOn: null }),
          // In Jobber's Unscheduled list already, with nothing to publish.
          stop('in-jobber', { status: 'UNSCHEDULED', scheduledOn: null }),
        ],
      });
      fireEvent.click(screen.getByRole('button', { name: 'Publish the rest' }));

      expect(screen.getByRole('button', { name: 'Publish 5 inspections and 1 unscheduled' })).toBeTruthy();
    });

    it('publishes at once when the days stay where they are', () => {
      const moveStart = { mutate: vi.fn(), isPending: false };
      const publish = { mutate: vi.fn(), isPending: false };
      const dialog = openPublish({ moveStart, publish });

      fireEvent.click(within(dialog).getByRole('button', { name: 'Publish 3 inspections' }));

      expect(moveStart.mutate).not.toHaveBeenCalled();
      expect(publish.mutate).toHaveBeenCalledWith('plan-1', expect.anything());
    });
  });

  /** The office (2026-09-18): a visit waiting for its unit has a day, and still needs one chosen. */
  it('counts a visit still without its unit as needing attention', () => {
    mount({ stops: [stop('s1'), stop('s2', { unitResolution: 'UNRESOLVED' })] });

    fireEvent.click(screen.getByRole('button', { name: '1 needs attention' }));
    expect(url.set).toHaveBeenCalledWith({ tab: 'visits', show: 'attention' });
    expect((screen.getByRole('button', { name: 'Publish' }) as HTMLButtonElement).disabled).toBe(false);
  });

  /**
   * The office (2026-09-18): "there's no function or control to fix it". The
   * unit is chosen right in the list, and a unit another visit in the building
   * already has says so.
   */
  it('chooses the unit of a visit waiting for one where it is listed', async () => {
    url.state = { quarter: '2026-4', tab: 'visits', day: '', view: 'month', show: 'attention' };
    const units = [
      { id: 'unit-house', name: 'House', addressLine1: '4815 N Fictional St' },
      { id: 'unit-half', name: '1/2', addressLine1: '4815 1/2 N Fictional St' },
    ];
    const chosen = stop('s1', { buildingUnits: units, unitResolution: 'MANUAL', propertywareUnit: units[0] });
    const waiting = stop('s2', { buildingUnits: units, unitResolution: 'UNRESOLVED', propertywareUnit: null });
    const editStop = { mutateAsync: vi.fn().mockResolvedValue({}), isPending: false };
    mount({ stops: [chosen, waiting], editStop });

    fireEvent.click(screen.getByRole('button', { name: /Change the unit of visit 2/ }));
    expect(await screen.findByText('Already chosen for another visit here')).toBeTruthy();
    fireEvent.click(await screen.findByRole('option', { name: /1\/2/ }));

    await waitFor(() => expect(editStop.mutateAsync).toHaveBeenCalledWith({ stopId: 's2', propertywareUnitId: 'unit-half' }));
  });

  /**
   * The office (2026-09-20), on the quarter whose publish had failed: "I should
   * be able to rebuild it". A published quarter still has the visits it could
   * not create, and a rebuild only ever touches those.
   */
  it('offers Rebuild and Publish the rest on a quarter that has been published', () => {
    mount({ plans: [{ ...PLAN, status: 'PUBLISH_FAILED' }] });

    expect(screen.getByRole('button', { name: 'Rebuild' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Publish the rest' })).toBeTruthy();
  });

  /**
   * The office (2026-09-21), opening Q3 to look for visits a Jobber backfill
   * had just brought in, and being offered "Build the Q3 2026 plan": "we are
   * not planning now cause we are fetching".
   */
  it('does not offer to plan a quarter that is already under way', () => {
    url.state = { quarter: '2026-3', tab: 'schedule', day: '', view: 'month', show: 'all' };
    mount({ plans: [] });

    expect(screen.getByText('Q3 2026 was run outside this plan')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Build the/ })).toBeNull();
    expect(screen.getByRole('link', { name: 'See the inspections' })).toBeTruthy();
  });

  /**
   * The office (2026-09-20): "we want to see the scheduled visits too so we
   * will know how many are scheduled and how many are unscheduled".
   */
  it('counts the scheduled visits beside the unscheduled ones', () => {
    const waiting = stop('s3', {
      status: 'UNSCHEDULED',
      scheduledOn: null,
      assignedTechnicianId: null,
      assignedTechnician: null,
    });
    url.state = { quarter: '2026-4', tab: 'visits', day: '', view: 'month', show: 'all' };
    mount({ stops: [stop('s1'), stop('s2', { status: 'PUBLISHED', inspectionId: 'insp-1' }), waiting] });

    expect(screen.getByRole('button', { name: 'Scheduled 2' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Unscheduled 1' })).toBeTruthy();
  });

  /**
   * The office (2026-09-20), after publishing a quarter with visits that had no
   * day: "then create an unscheduled also in the console". Jobber lists them;
   * so does this.
   */
  it('lists the visits published to Jobber with no day, and opens one to place it', () => {
    url.state = { quarter: '2026-4', tab: 'visits', day: '', view: 'month', show: 'unscheduled' };
    const waiting = stop('s2', {
      status: 'UNSCHEDULED',
      scheduledOn: null,
      positionInDay: null,
      assignedTechnicianId: null,
      assignedTechnician: null,
    });
    mount({ plans: [{ ...PLAN, status: 'PUBLISHED' }], stops: [stop('s1'), waiting] });

    // The segmented control sets its count beside the label rather than after a space.
    expect(screen.getByRole('button', { name: 'Unscheduled 1' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByText(/a published one is also in Jobber’s Unscheduled list/)).toBeTruthy();
    expect(within(screen.getByTestId('plan-attention-map')).getByText('s2: NO_DAY')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Give it a day: s2 Any St' }));
    expect(within(screen.getByRole('dialog')).getByRole('heading', { name: 's2 Any St' })).toBeTruthy();
  });

  /**
   * The office (2026-12-28), on two visits published with no day: "I want to
   * know what group are those unschedule and why they became unscheduled during
   * the publishing". The map above them showed every other property and neither
   * of the two, and the list said only "Unscheduled in Jobber".
   */
  describe('the visits with no day', () => {
    const dayless = (id: string, overrides: Record<string, unknown> = {}) =>
      stop(id, {
        status: 'UNSCHEDULED',
        scheduledOn: null,
        positionInDay: null,
        assignedTechnicianId: null,
        assignedTechnician: null,
        jobberVisitId: `visit-${id}`,
        templateGroup: null,
        ...overrides,
      });
    const nowhere = { latitude: null, longitude: null };
    const open = (stops: unknown[]) => {
      url.state = { quarter: '2026-4', tab: 'visits', day: '', view: 'month', show: 'unscheduled' };
      mount({ plans: [{ ...PLAN, status: 'PUBLISHED' }], stops: stops as ReturnType<typeof stop>[] });
      return within(screen.getByRole('table', { name: 'Visits with no day' }));
    };

    it('names each one’s group, why it has no day, and where Jobber has it', () => {
      const table = open([
        dayless('s2', nowhere),
        dayless('s3', {
          templateGroup: { id: 'group-7', position: 7, name: 'Sample North', color: '#336699' },
          blockedCode: 'NOT_PLACED',
          blockedMessage: 'Every day is full.',
        }),
      ]);

      const [, first, second] = table.getAllByRole('row');
      expect(first).toHaveTextContent(/In no group.*Not on the map.*Its address was not found.*Unscheduled list/);
      expect(second).toHaveTextContent(/Group 7 · Sample North.*No day found for it.*Every day is full\./);
    });

    it('leaves the map out when it can show none of them', () => {
      open([stop('s1'), dayless('s2', nowhere)]);
      expect(screen.queryByTestId('plan-attention-map')).toBeNull();
    });

    it('counts the ones the map cannot show beside those it can', () => {
      open([dayless('s2', nowhere), dayless('s3')]);
      expect(screen.getByTestId('plan-attention-map')).toBeTruthy();
      expect(screen.getByText(/1 is not on the map: the address was not found\./)).toBeTruthy();
    });

    it('says in the visit’s own window why, its group, and that Jobber has it with no day', () => {
      open([dayless('s2', nowhere)]);
      fireEvent.click(screen.getByRole('button', { name: 'Give it a day: s2 Any St' }));

      const dialog = within(screen.getByRole('dialog'));
      expect(dialog.getByRole('alert')).toHaveTextContent(/Not on the map.*Its address was not found/);
      expect(dialog.getByText('In no group')).toBeTruthy();
      expect(dialog.getByText('Unscheduled list')).toBeTruthy();
      expect(dialog.queryByText('Booked')).toBeNull();
      expect(dialog.getByText('Not placed yet')).toBeTruthy();
    });
  });

  /**
   * The office (2026-09-20), on a quarter whose publish had failed: "opening
   * this dialougue wont let me edit it". A visit with no inspection stays
   * changeable whatever the quarter's state.
   */
  it('still lets a visit with no day be changed after the quarter is published', () => {
    url.state = { quarter: '2026-4', tab: 'visits', day: '', view: 'month', show: 'all' };
    const failed = stop('s2', {
      status: 'FAILED',
      scheduledOn: null,
      positionInDay: null,
      assignedTechnicianId: null,
      assignedTechnician: null,
      blockedMessage: 'This stop has no property or no scheduled day.',
    });
    mount({ plans: [{ ...PLAN, status: 'PUBLISH_FAILED' }], stops: [failed] });

    fireEvent.pointerDown(screen.getByRole('button', { name: 'Change the visit at s2 Any St' }), {
      button: 0,
      pointerId: 1,
      pointerType: 'mouse',
    });
    expect(screen.getByRole('menuitem', { name: /Give it a day and a technician/ })).toBeTruthy();
  });

  /**
   * The office (2026-09-20), beside Jobber's unscheduled appointments and its
   * map: "kaning naka needs attention pwede nato ni ma latag tanan sa map para
   * makita ni sila asa dapita?"
   */
  it('lays every visit needing attention out on a map, the planned ones behind them', () => {
    url.state = { quarter: '2026-4', tab: 'visits', day: '', view: 'month', show: 'attention' };
    const noDay = stop('s2', {
      status: 'BLOCKED',
      blockedCode: 'NOT_PLACED',
      blockedMessage: 'No day has room.',
      scheduledOn: null,
      assignedTechnicianId: null,
      assignedTechnician: null,
    });
    const noTechnician = stop('s3', { assignedTechnicianId: null, assignedTechnician: null, status: 'BLOCKED' });
    mount({ stops: [stop('s1'), noDay, noTechnician] });

    const map = screen.getByTestId('plan-attention-map');
    expect(within(map).getByText('s2: NO_DAY')).toBeTruthy();
    expect(within(map).getByText('s3: NO_TECHNICIAN')).toBeTruthy();
    expect(within(map).getByText('planned behind: s1')).toBeTruthy();
  });

  it('says how many visits needing attention have no location to put on the map', () => {
    url.state = { quarter: '2026-4', tab: 'visits', day: '', view: 'month', show: 'attention' };
    const nowhere = stop('s2', { status: 'BLOCKED', scheduledOn: null, assignedTechnicianId: null, latitude: null, longitude: null });
    const somewhere = stop('s3', { status: 'BLOCKED', scheduledOn: null, assignedTechnicianId: null });
    mount({ stops: [stop('s1'), nowhere, somewhere] });

    expect(screen.getByText(/1 is not on the map: the address was not found\./)).toBeTruthy();
  });

  /** The office (2026-10-05): "let's remove this Ask AI". */
  it('offers no AI advice on the days', () => {
    mount();

    expect(screen.queryByRole('button', { name: /Ask AI/ })).toBeNull();
  });

  /**
   * The office (2026-09-20), looking at visits the planner could not place: "how
   * can we resolve this if we can't assign this?" The visit's own window is where
   * a day and a technician are given, and the list now says so.
   */
  it('opens a visit the planner could not place, to give it a day and a technician', async () => {
    url.state = { quarter: '2026-4', tab: 'visits', day: '', view: 'month', show: 'attention' };
    const blocked = stop('s1', {
      status: 'BLOCKED',
      blockedCode: 'NOT_PLACED',
      blockedMessage: 'Every crew member’s day in this visit’s month is already full.',
      scheduledOn: null,
      positionInDay: null,
      assignedTechnicianId: null,
      assignedTechnician: null,
    });
    mount({ stops: [blocked] });

    // The menu opens on pointer down, as Radix does it.
    fireEvent.pointerDown(screen.getByRole('button', { name: /Change the visit at s1 Any St/ }), {
      button: 0,
      ctrlKey: false,
      pointerId: 1,
      pointerType: 'mouse',
    });
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Give it a day and a technician…' }));

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('heading', { name: 's1 Any St' })).toBeTruthy();
    // The day and the technician are its own controls in the window.
    expect(within(dialog).getByRole('button', { name: /Change the date/ })).toBeTruthy();
    expect(within(dialog).getByRole('button', { name: /Change the technician/ })).toBeTruthy();
  });

  /** A day starts at the office (2026-10-22); its driving between the properties is shown apart from the drive from it. */
  it('shows the drive from the office and when to leave, apart from the driving between properties', () => {
    mount({ day: { ...DAY, originKind: 'OFFICE', homeDriveSeconds: 35 * 60, homeDriveMeters: 42_000 } });

    const day = screen.getByRole('region', { name: /Thursday, October 1, Moses Rivera/ });
    expect(within(day).getByText('From the office')).toBeTruthy();
    expect(within(day).getByText('35 min · 42 km · leave 8:25 AM')).toBeTruthy();
    expect(within(day).getByText('35 min from the office')).toBeTruthy();
    expect(within(day).getByText(/^20 min between properties/)).toBeTruthy();
    expect(within(day).getByText(/the drive from the office is shown apart/)).toBeTruthy();
  });

  /** A day measured before days started at the office still says it was driven from home, and how to change that. */
  it('says a day measured before 2026-10-22 was routed from the technician’s home', () => {
    mount({ day: { ...DAY, originKind: 'HOME', homeDriveSeconds: 35 * 60, homeDriveMeters: 42_000 } });

    const day = screen.getByRole('region', { name: /Thursday, October 1, Moses Rivera/ });
    expect(within(day).getByText('From home')).toBeTruthy();
    expect(within(day).getByText('35 min from home')).toBeTruthy();
    expect(within(day).getByText(/before days started at the office\. Optimize the route to start it from the office/)).toBeTruthy();
  });

  /**
   * The office (2026-09-19): no drive over twenty minutes from one property to
   * the next -- said on the drive itself. The day is not counted "outside the
   * rules" in the summary (the office, 2026-10-17).
   */
  it('shows a drive between properties over the limit, and counts no day outside the rules', () => {
    const long = { ...DAY, stops: DAY.stops.map((entry) => (entry.id === 's3' ? { ...entry, driveSecondsForecast: 25 * 60 } : entry)) };
    mount({ day: long });

    const day = screen.getByRole('region', { name: /Thursday, October 1, Moses Rivera/ });
    expect(within(day).getByText('25 min drive · over the 20 min between properties')).toBeTruthy();
    expect(screen.queryByText(/outside the rules/)).toBeNull();
  });

  it('takes the calendar to the month of the day in the address', () => {
    const november = { ...DAY, id: 'day-2', date: '2026-11-05T00:00:00.000Z' };
    const { rerender } = mount({ otherDays: [november] });
    expect(screen.getByRole('button', { name: 'October 2026: choose a month' })).toBeTruthy();

    url.state = { ...url.state, day: 'day-2' };
    rerender(<PlanningPage />);
    expect(screen.getByRole('button', { name: 'November 2026: choose a month' })).toBeTruthy();
  });

  /**
   * The grid went to January while its heading still said December (2026-12-19).
   * The plan and its days are two reads, and either can be the first back.
   */
  it.each(['plan', 'days'])('takes the calendar along when the plan’s start moves, the %s read first', (first) => {
    const days = { ...DAY, date: '2026-09-17T00:00:00.000Z' };
    const moved = { ...DAY, date: '2026-11-05T00:00:00.000Z' };
    const early = [{ ...PLAN, startsOn: '2026-09-17T00:00:00.000Z' }];
    const late = [{ ...PLAN, startsOn: '2026-11-05T00:00:00.000Z' }];
    const { rerender } = mount({ plans: early, day: days });
    expect(screen.getByRole('button', { name: 'September 2026: choose a month' })).toBeTruthy();

    answer(first === 'plan' ? { plans: late, day: days } : { plans: early, day: moved });
    rerender(<PlanningPage />);
    answer({ plans: late, day: moved });
    rerender(<PlanningPage />);

    expect(screen.getByRole('button', { name: 'November 2026: choose a month' })).toBeTruthy();
    expect(screen.getByRole('region', { name: 'November 2026' })).toBeTruthy();
  });

  it('stays on the month in view when the plan is read again and starts where it did', () => {
    const { rerender } = mount();
    fireEvent.click(screen.getByRole('button', { name: 'Next month' }));
    expect(screen.getByRole('button', { name: 'November 2026: choose a month' })).toBeTruthy();

    answer({ day: { ...DAY, stops: [...DAY.stops] } });
    rerender(<PlanningPage />);

    expect(screen.getByRole('button', { name: 'November 2026: choose a month' })).toBeTruthy();
  });

  /** A day that starts at its first job: a trip's later days, or one built before days had a start. */
  it('says when a day starts at its first job', () => {
    mount();

    const day = screen.getByRole('region', { name: /Thursday, October 1, Moses Rivera/ });
    expect(within(day).getByText('not used')).toBeTruthy();
    expect(within(day).getByText(/Starts at its first job\. Optimize the route to start it from the office/)).toBeTruthy();
  });

  it('puts one day, or every day, in the order that drives least from the office', () => {
    const optimizeDay = { mutate: vi.fn(), isPending: false };
    const optimizeDays = { mutate: vi.fn(), isPending: false };
    mount({ optimizeDay, optimizeDays });

    fireEvent.click(screen.getByRole('button', { name: 'Optimize the route of Thu, Oct 1 · Moses Rivera' }));
    expect(optimizeDay.mutate).toHaveBeenCalledWith({ planId: 'plan-1', dayId: 'day-1' }, expect.anything());

    fireEvent.click(screen.getByRole('button', { name: /Optimize every day/ }));
    expect(optimizeDays.mutate).toHaveBeenCalledWith('plan-1', expect.anything());
  });

  /** A property clicked on the map joins the day picked, as one clicked in the Group maker joins the group built. */
  it('moves a visit with no day into the day picked, once asked', async () => {
    const moveToDay = { mutate: vi.fn(), isPending: false };
    mount({
      moveToDay,
      stops: [
        stop('s1'),
        stop('s2', { inspectionType: 'HVAC' }),
        stop('s3'),
        stop('s4', { scheduledOn: null, positionInDay: null, assignedTechnicianId: null, assignedTechnician: null, latitude: 29.8 }),
      ],
    });

    // Only the day picked is drawn (the office, 2026-10-05) until the others are asked for.
    await screen.findByRole('button', { name: 'Pin of s1 Any St' });
    expect(screen.queryByRole('button', { name: 'Pin of s4 Any St' })).toBeNull();
    fireEvent.click(screen.getByRole('switch', { name: 'Show other days' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Pin of s4 Any St' }));

    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText('Move s4 Any St to Thu, Oct 1 · Moses Rivera?')).toBeTruthy();
    expect(within(dialog).getByText(/It has no day yet/)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Move here' }));
    expect(moveToDay.mutate).toHaveBeenCalledWith({ planId: 'plan-1', dayId: 'day-1', stopId: 's4' }, expect.anything());
  });

  it('opens the details of one of the day’s own visits clicked on the map', async () => {
    mount();

    fireEvent.click(await screen.findByRole('button', { name: 'Pin of s2 Any St' }));

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('heading', { name: 's2 Any St' })).toBeTruthy();
  });

  /** A booking keeps its technician from here: giving it to someone else is sent to Jobber from its inspection. */
  it('will not move a booked visit onto another technician’s day from the map', async () => {
    const moveToDay = { mutate: vi.fn(), isPending: false };
    const kevins = {
      ...DAY,
      id: 'day-2',
      technicianId: 'tech-2',
      technician: { id: 'tech-2', displayName: 'Kevin Grant' },
      stops: [{ ...DAY.stops[0]!, id: 's9', status: 'PUBLISHED', address: '9 Any St', latitude: 29.8 }],
    };
    mount({ moveToDay, otherDays: [kevins] });

    fireEvent.click(screen.getByRole('switch', { name: 'Show other days' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Pin of 9 Any St' }));

    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText(/moves here only to another day of the same technician/)).toBeTruthy();
    expect((within(dialog).getByRole('button', { name: 'Move here' }) as HTMLButtonElement).disabled).toBe(true);
    expect(moveToDay.mutate).not.toHaveBeenCalled();
  });

  /** The office asked to see a planned visit the way Jobber shows one (2026-09-16). */
  it('opens a visit’s details from its place in the day', async () => {
    mount();

    fireEvent.click(screen.getByRole('button', { name: 'Details of stop 2, 2 Any St' }));

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('heading', { name: 's2 Any St' })).toBeTruthy();
    expect(within(dialog).getByText('s2 Any St - Zone 1 - Q4 2026 Tenant Benefit Package')).toBeTruthy();
    // The Details, word for word as Jobber will get them.
    expect(within(dialog).getByText(/Instruction for completion/)).toBeTruthy();
    expect(within(dialog).getByText('9:40 AM – 10:25 AM')).toBeTruthy();
    expect(within(dialog).getByText('10 min from stop 1')).toBeTruthy();
    expect(within(dialog).getByText('Tenant of s2')).toBeTruthy();
    expect(within(dialog).getByText('20x25x1 · Hallway ceiling')).toBeTruthy();
    expect(within(dialog).getByText('Booked once the plan is published')).toBeTruthy();
  });

  it('shows the first visit’s drive from the office, with when to leave', async () => {
    mount({ day: { ...DAY, originKind: 'OFFICE', homeDriveSeconds: 35 * 60, homeDriveMeters: 42_000 } });

    fireEvent.click(screen.getByRole('button', { name: 'Details of stop 1, 1 Any St' }));

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('35 min from the office · 42 km · leave 8:25 AM')).toBeTruthy();
  });

  /** The office edits a draft visit where it reads it (2026-09-16): each value is its own control. */
  it('lets a coordinator change a draft visit’s values in its window', async () => {
    mount();
    fireEvent.click(screen.getByRole('button', { name: 'Details of stop 2, 2 Any St' }));
    const dialog = await screen.findByRole('dialog');
    for (const value of ['the date', 'the technician', 'the time on site', 'the kind of visit', 'the title', 'the Details'])
      expect(within(dialog).getByRole('button', { name: new RegExp(`Change ${value}`) })).toBeTruthy();
  });

  /**
   * The office (2026-10-06): a booked visit is changed from its window too, its
   * changes sent to Jobber -- until somebody has started it.
   */
  it('lets a coordinator change a booked visit in its window, and nothing of one already started', async () => {
    const booking = { status: 'SCHEDULED', changeable: true, title: null, details: null };
    mount({
      plans: [{ ...PLAN, status: 'PUBLISHED' }],
      stops: [
        stop('s1'),
        stop('s2', { status: 'PUBLISHED', inspectionId: 'insp-1', jobberVisitId: 'jv-2', booking }),
        stop('s3', { status: 'PUBLISHED', inspectionId: 'insp-3', jobberVisitId: 'jv-3', booking: { ...booking, status: 'IN_PROGRESS', changeable: false } }),
      ],
    });

    fireEvent.click(screen.getByRole('button', { name: 'Details of stop 2, 2 Any St' }));
    const booked = await screen.findByRole('dialog');
    for (const value of ['the date', 'the technician', 'the time on site', 'the title', 'the Details'])
      expect(within(booked).getByRole('button', { name: new RegExp(`Change ${value}`) })).toBeTruthy();
    // Booked for this kind of visit: its inspection was made for it.
    expect(within(booked).queryByRole('button', { name: /Change the kind of visit/ })).toBeNull();
    fireEvent.keyDown(booked, { key: 'Escape' });

    fireEvent.click(screen.getByRole('button', { name: 'Details of stop 3, 3 Any St' }));
    const started = (await screen.findAllByRole('dialog')).at(-1)!;
    expect(within(started).queryByRole('button', { name: /^Change / })).toBeNull();
  });

  it('opens a visit’s details from the visits table', async () => {
    url.state = { quarter: '2026-4', tab: 'visits', day: '', view: 'month', show: 'all' };
    mount();

    fireEvent.click(screen.getByRole('button', { name: 'Details of the visit at s3 Any St' }));

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('heading', { name: 's3 Any St' })).toBeTruthy();
  });

  /** The office's rules: a zone each a day, moving daily (2026-10-03); Mondays kept for reschedules. */
  it('shows the crew, the zone each day is in, and the Mondays kept for reschedules', () => {
    mount();

    // The zone is the day's own, on its chip and on its visits.
    expect(screen.getByRole('button', { name: /^Thursday, October 1: Moses Rivera, 3 visits \(1 HVAC\), zone 1,/ })).toBeTruthy();
    expect(screen.getAllByText('Katy · Zone 1').length).toBeGreaterThan(0);

    fireEvent.click(screen.getByRole('button', { name: 'How days are built' }));
    expect(screen.getByText('Moses Rivera, Kevin Grant, Emanuel Hall')).toBeTruthy();
    // Too far for a day's drive, so a trip -- planned when the quarter is rebuilt.
    expect(screen.getByText('Zone 5: a trip for whoever lives nearest, planned at the next Rebuild')).toBeTruthy();
    expect(screen.getByText(/Mondays from week 2 are kept free for rescheduled visits/)).toBeTruthy();
  });

  it('publishes a draft whose visits are all placed', () => {
    mount();

    expect((screen.getByRole('button', { name: 'Publish' }) as HTMLButtonElement).disabled).toBe(false);
  });
});

/**
 * A published quarter's visits taken off their days, to be grouped again (the
 * office, 2026-10-15): the booked ones' inspections deleted and their Jobber
 * visits sent to its Unscheduled list.
 */
describe('unscheduling a published quarter’s visits', () => {
  const PUBLISHED = { ...PLAN, status: 'PUBLISHED' };
  const booking = { status: 'SCHEDULED', changeable: true, title: null, details: null };

  it('reads back what goes from a day on, and which stay and why, before unscheduling', () => {
    const unschedule = { mutate: vi.fn(), isPending: false };
    mount({
      plans: [PUBLISHED],
      unschedule,
      unschedulePreview: {
        isLoading: false,
        data: {
          booked: 12,
          notBooked: 2,
          kept: [{ stopId: 's9', address: '9 Any St', date: '2026-10-21', reason: 'IN_USE' }],
          firstDay: '2026-10-20',
          lastDay: '2026-12-31',
          jobberSwitchedOff: false,
        },
      },
    });

    openMenu('More');
    fireEvent.click(screen.getByRole('menuitem', { name: 'Unschedule pending visits…' }));
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText(/pending visits go to Jobber’s Unscheduled list/)).toBeTruthy();
    expect(within(dialog).getByText(/planned but never sent to/)).toBeTruthy();
    expect(within(dialog).getByText(/9 Any St — started, recorded on or done/)).toBeTruthy();
    // The office (2026-10-15): only pending visits go; completed ones stay the same.
    expect(within(dialog).getByText(/Started, submitted and completed visits stay exactly as they are/)).toBeTruthy();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Unschedule 14 pending visits' }));
    // Tomorrow, in Texas, unless another day is chosen.
    expect(unschedule.mutate).toHaveBeenCalledWith({ planId: PLAN.id, from: '2026-09-20' }, expect.anything());
  });

  it('refuses while Jobber cannot be told', () => {
    mount({
      plans: [PUBLISHED],
      unschedulePreview: {
        isLoading: false,
        data: { booked: 3, notBooked: 0, kept: [], firstDay: '2026-10-20', lastDay: '2026-10-22', jobberSwitchedOff: true },
      },
    });

    openMenu('More');
    fireEvent.click(screen.getByRole('menuitem', { name: 'Unschedule pending visits…' }));
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText(/does not send changes to Jobber/)).toBeTruthy();
    expect((within(dialog).getByRole('button', { name: 'Unschedule 3 pending visits' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('is not offered on a draft, which has nothing booked', () => {
    mount();

    openMenu('More');
    expect(screen.queryByRole('menuitem', { name: 'Unschedule pending visits…' })).toBeNull();
  });

  it('unschedules one booked visit from its window', async () => {
    const unschedule = { mutate: vi.fn(), isPending: false };
    mount({
      plans: [PUBLISHED],
      unschedule,
      stops: [stop('s1'), stop('s2', { status: 'PUBLISHED', inspectionId: 'insp-1', jobberVisitId: 'jv-2', booking }), stop('s3')],
    });

    fireEvent.click(screen.getByRole('button', { name: 'Details of stop 2, 2 Any St' }));
    const window = await screen.findByRole('dialog');
    fireEvent.click(within(window).getByRole('button', { name: 'Unschedule' }));

    const confirm = (await screen.findAllByRole('dialog')).at(-1)!;
    expect(within(confirm).getByText(/moves to the Unscheduled list on the same job/)).toBeTruthy();
    fireEvent.click(within(confirm).getByRole('button', { name: 'Unschedule' }));
    expect(unschedule.mutate).toHaveBeenCalledWith({ planId: PLAN.id, stopIds: ['s2'] }, expect.anything());
  });

  it('offers no unscheduling of a visit somebody has started', async () => {
    mount({
      plans: [PUBLISHED],
      stops: [stop('s1'), stop('s2', { status: 'PUBLISHED', inspectionId: 'insp-1', booking: { ...booking, status: 'IN_PROGRESS', changeable: false } }), stop('s3')],
    });

    fireEvent.click(screen.getByRole('button', { name: 'Details of stop 2, 2 Any St' }));
    const window = await screen.findByRole('dialog');
    expect(within(window).queryByRole('button', { name: 'Unschedule' })).toBeNull();
  });
});

/**
 * What Publish did, taken back (the office, 2026-12-24): "an option to
 * unschedule/unbook or remove the published TBP too" -- off the schedule and out
 * of Jobber.
 */
describe('unpublishing a quarter', () => {
  const PUBLISHED = { ...PLAN, status: 'PUBLISHED' };
  const booking = { status: 'SCHEDULED', changeable: true, title: null, details: null };
  const FACTS = {
    booked: 12,
    waiting: 2,
    kept: [] as unknown[],
    firstDay: '2026-10-20',
    lastDay: '2026-12-31',
    backToDraft: true,
    jobberSwitchedOff: false,
  };
  const openDialog = () => {
    openMenu('More');
    fireEvent.click(screen.getByRole('menuitem', { name: 'Unpublish and remove from Jobber…' }));
    return screen.getByRole('dialog');
  };
  const preview = (facts: Record<string, unknown> = {}) => ({ isLoading: false, data: { ...FACTS, ...facts } });

  it('reads back what leaves the schedule and Jobber, and that the quarter is a draft again, before doing it', () => {
    const unpublish = { mutate: vi.fn(), isPending: false };
    mount({ plans: [PUBLISHED], unpublish, unpublishPreview: preview() });

    const dialog = openDialog();
    expect(within(dialog).getByText(/booked visits leave the schedule and Jobber/)).toBeTruthy();
    expect(within(dialog).getByText(/with no day leave Jobber’s Unscheduled list/)).toBeTruthy();
    expect(within(dialog).getByText(/so it becomes a draft again/)).toBeTruthy();
    // Nothing goes until it is confirmed.
    expect(unpublish.mutate).not.toHaveBeenCalled();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Unpublish 14 visits' }));
    expect(unpublish.mutate).toHaveBeenCalledWith({ planId: PLAN.id, from: '2026-09-20' }, expect.anything());
  });

  it('says the quarter stays published when some of its visits stay booked, and why they do', () => {
    mount({
      plans: [PUBLISHED],
      unpublishPreview: preview({
        backToDraft: false,
        kept: [{ stopId: 's9', address: '9 Any St', date: '2026-10-21', reason: 'AT_JOBBER' }],
      }),
    });

    const dialog = openDialog();
    expect(within(dialog).getByText(/stays published/)).toBeTruthy();
    expect(within(dialog).getByText(/9 Any St — Jobber is still booking it/)).toBeTruthy();
  });

  it('refuses while Jobber cannot be told', () => {
    mount({ plans: [PUBLISHED], unpublishPreview: preview({ jobberSwitchedOff: true }) });

    const dialog = openDialog();
    expect(within(dialog).getByText(/does not send changes to Jobber/)).toBeTruthy();
    expect((within(dialog).getByRole('button', { name: 'Unpublish 14 visits' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('is not offered on a draft, which has nothing published', () => {
    mount();

    openMenu('More');
    expect(screen.queryByRole('menuitem', { name: 'Unpublish and remove from Jobber…' })).toBeNull();
  });

  it('unpublishes one booked visit from its window', async () => {
    const unpublish = { mutate: vi.fn(), isPending: false };
    mount({
      plans: [PUBLISHED],
      unpublish,
      stops: [stop('s1'), stop('s2', { status: 'PUBLISHED', inspectionId: 'insp-1', jobberVisitId: 'jv-2', booking }), stop('s3')],
    });

    fireEvent.click(screen.getByRole('button', { name: 'Details of stop 2, 2 Any St' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Unpublish' }));

    const confirm = (await screen.findAllByRole('dialog')).at(-1)!;
    expect(within(confirm).getByText(/removed from Jobber with its job closed/)).toBeTruthy();
    fireEvent.click(within(confirm).getByRole('button', { name: 'Unpublish' }));
    expect(unpublish.mutate).toHaveBeenCalledWith({ planId: PLAN.id, stopIds: ['s2'] }, expect.anything());
  });

  it.each([
    ['somebody has started', { status: 'PUBLISHED', inspectionId: 'insp-1', booking: { ...booking, status: 'IN_PROGRESS', changeable: false } }],
    ['was never published', { status: 'PLANNED' }],
  ])('offers nothing to take back for a visit that %s', async (_which, overrides) => {
    mount({ plans: [PUBLISHED], stops: [stop('s1'), stop('s2', overrides), stop('s3')] });

    fireEvent.click(screen.getByRole('button', { name: 'Details of stop 2, 2 Any St' }));
    expect(within(await screen.findByRole('dialog')).queryByRole('button', { name: 'Unpublish' })).toBeNull();
  });
});

/**
 * A move-out booked onto a technician's benefit-package day after the quarter
 * was published (the office, 2026-10-01): the day gives up the three visits
 * furthest from it, to the Monday after -- offered, and moved only once the
 * office confirms, because moving a visit sends Jobber an edit.
 */
describe('move-outs booked onto a published day since the plan', () => {
  const CONFLICT = {
    date: '2026-10-07',
    technician: { id: 'tech-1', displayName: 'Moses Rivera' },
    bookings: [{ inspectionId: 'move-out-1', kind: 'MOVE_OUT', address: '9 Move Out Ln' }],
    visits: 6,
    suggested: [
      { inspectionId: 'far-3', address: '3 Far St', metresFromBooking: 7000 },
      { inspectionId: 'far-2', address: '2 Far St', metresFromBooking: 6000 },
      { inspectionId: 'far-1', address: '1 Far St', metresFromBooking: 5000 },
    ],
    monday: '2026-10-19',
    mondayLoad: 2,
  };
  const PUBLISHED = { ...PLAN, status: 'PUBLISHED' };

  it('offers the visits furthest from it for the Monday after, and moves them once confirmed', () => {
    const moveToMonday = { mutate: vi.fn(), isPending: false };
    mount({ plans: [PUBLISHED], lateMoveOuts: { conflicts: [CONFLICT], jobberEditsPushed: true }, moveToMonday });

    const panel = screen.getByRole('region', { name: 'Move-outs booked since the plan' });
    expect(within(panel).getByText(/move-out at 9 Move Out Ln · 6 benefit-package visits that day/)).toBeTruthy();
    fireEvent.click(within(panel).getByRole('button', { name: 'Move 3 to Mon, Oct 19…' }));
    expect(screen.getByText('Moses Rivera already has 2 visits on Mon, Oct 19.')).toBeTruthy();
    expect(moveToMonday.mutate).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Move 3 visits' }));

    expect(moveToMonday.mutate.mock.calls[0]![0]).toEqual({
      planId: 'plan-1',
      date: '2026-10-07',
      technicianId: 'tech-1',
      inspectionIds: ['far-3', 'far-2', 'far-1'],
    });
  });

  it('does not offer the move when edits are not sent to Jobber, and says where to make it', () => {
    mount({ plans: [PUBLISHED], lateMoveOuts: { conflicts: [CONFLICT], jobberEditsPushed: false } });

    const panel = screen.getByRole('region', { name: 'Move-outs booked since the plan' });
    expect((within(panel).getByRole('button', { name: /^Move 3/ }) as HTMLButtonElement).disabled).toBe(true);
    expect(within(panel).getByText('Edits are not sent to Jobber from here: move them in Jobber.')).toBeTruthy();
  });

  it('says to move them by hand when the quarter has no Monday left', () => {
    mount({ plans: [PUBLISHED], lateMoveOuts: { conflicts: [{ ...CONFLICT, monday: null }], jobberEditsPushed: true } });

    expect(screen.getByText('No Monday is left in the quarter after this day: move them by hand.')).toBeTruthy();
  });

  it('shows nothing when no move-out was booked since', () => {
    mount({ plans: [PUBLISHED] });

    expect(screen.queryByRole('region', { name: 'Move-outs booked since the plan' })).toBeNull();
  });
});

describe('the benefit package’s changes since last quarter', () => {
  const PLACE = { status: 'PUBLISHED', scheduledOn: '2026-08-05', technician: 'Moses Rivera', group: { position: 3, name: 'North', color: '#4363d8' } };
  const CHANGES = {
    planId: 'plan-1',
    previous: { planId: 'plan-q3', quarterYear: 2026, quarterNumber: 3 },
    left: [
      {
        buildingId: 'building-l',
        address: '12 Left Ln',
        reasons: [{ code: 'OPTED_OUT', since: '2026-10-14T15:00:00.000Z', by: 'Erika', detail: null }],
        lastQuarter: PLACE,
        thisQuarter: { status: 'PUBLISHED', scheduledOn: '2026-11-03', technician: 'Kevin Grant', group: null },
      },
    ],
    joined: [
      { buildingId: 'building-m', address: '4 New St', joinedAt: '2026-10-13T08:00:00.000Z', firstOnReport: null, thisQuarter: null },
    ],
    history: [
      {
        id: 'change-1',
        buildingId: 'building-l',
        address: '12 Left Ln',
        kind: 'LEFT',
        source: 'OFFICE',
        reason: 'OPTED_OUT',
        detail: null,
        by: 'Erika',
        occurredAt: '2026-10-14T15:00:00.000Z',
      },
    ],
    historyMore: 0,
  };

  it('is read only once its tab is open', () => {
    mount();

    expect(hooks.usePlanPackageChanges).toHaveBeenLastCalledWith('plan-1', false);
    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Package changes' }));
    expect(url.set).toHaveBeenCalledWith({ tab: 'package', show: 'all' });
  });

  it('names who left with the group they were visited in, and who is new with nowhere to go yet', () => {
    url.state = { quarter: '2026-4', tab: 'package', day: '', view: 'month', show: 'all' };
    mount({ packageChanges: CHANGES });

    expect(hooks.usePlanPackageChanges).toHaveBeenLastCalledWith('plan-1', true);
    expect(screen.getByText('1 left the package · 1 new since Q3 2026')).toBeTruthy();
    const left = screen.getByRole('region', { name: 'Left the package (1)' });
    expect(within(left).getByRole('link', { name: '12 Left Ln' }).getAttribute('href')).toBe('/properties/building-l');
    expect(within(left).getByText('Opted out of the benefit package on Oct 14, 2026 by Erika')).toBeTruthy();
    expect(within(left).getByText('Q3 2026: Aug 5 · Moses Rivera')).toBeTruthy();
    expect(within(left).getByText('North')).toBeTruthy();
    // Published this quarter: no switch cancels it by itself.
    expect(within(left).getByText('— still booked: cancel it or keep it')).toBeTruthy();

    const joined = screen.getByRole('region', { name: 'New since Q3 2026 (1)' });
    expect(within(joined).getByText('joined the package on Oct 13, 2026')).toBeTruthy();
    expect(within(joined).getByRole('link', { name: 'Find it a group' }).getAttribute('href')).toBe('/group-maker');

    const history = screen.getByRole('region', { name: 'Benefit package history' });
    expect(within(history).getByText('Left: opted out of the benefit package')).toBeTruthy();
    expect(within(history).getByText('Office, Erika')).toBeTruthy();
  });

  it('calls nothing new without a plan for last quarter to compare with', () => {
    url.state = { quarter: '2026-4', tab: 'package', day: '', view: 'month', show: 'all' };
    mount({ packageChanges: { ...CHANGES, previous: null, left: [], joined: [], history: [] } });

    expect(
      screen.getByText(
        'No property this quarter has left the benefit package. There is no plan for last quarter to compare with, so nothing is called new.',
      ),
    ).toBeTruthy();
    expect(screen.getByText('No history yet')).toBeTruthy();
  });
});

describe('where every property in the package stands this quarter', () => {
  const COVERAGE = {
    planId: 'plan-1',
    quarterYear: 2026,
    quarterNumber: 4,
    today: '2026-11-20',
    properties: [
      {
        buildingId: 'building-j',
        address: '14 Joiner Way',
        city: 'Katy',
        zone: '2',
        leases: 1,
        firstOnReport: '2026-10-20T13:00:00.000Z',
        group: 'NONE',
        detail: 'NOT_PLANNED',
        visit: null,
        previousLeaseOpen: 0,
        missingLeases: 1,
        missingLeaseAction: 'ADD',
      },
      {
        buildingId: 'building-u',
        address: '3 Unscheduled Rd',
        city: 'Conroe',
        zone: '1',
        leases: 1,
        firstOnReport: '2026-09-04T13:00:00.000Z',
        group: 'NOT_SCHEDULED',
        detail: 'NO_DAY',
        visit: {
          stopId: 's1',
          inspectionId: null,
          inspectionType: 'OCCUPIED',
          scheduledOn: null,
          technician: null,
          inspectionStatus: null,
          stopStatus: 'UNSCHEDULED',
          bookedInJobber: true,
          fromJobber: false,
          previousLease: false,
          note: null,
        },
        previousLeaseOpen: 0,
        missingLeases: 0,
        missingLeaseAction: null,
      },
    ],
    leftWithOpenVisit: [],
  };

  it('is read only once its tab is open', () => {
    mount();

    expect(hooks.usePlanCoverage).toHaveBeenLastCalledWith('plan-1', false);
    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Coverage' }));
    expect(url.set).toHaveBeenCalledWith({ tab: 'coverage', show: 'all' });
  });

  it('lists the properties with no visit, and opens a visit with no day in its window', () => {
    url.state = { quarter: '2026-4', tab: 'coverage', day: '', view: 'month', show: 'all' };
    mount({ coverage: COVERAGE });

    expect(hooks.usePlanCoverage).toHaveBeenLastCalledWith('plan-1', true);
    expect(screen.getByRole('link', { name: '14 Joiner Way' }).getAttribute('href')).toBe('/properties/building-j');
    fireEvent.click(screen.getByRole('button', { name: 'Open in the plan' }));
    expect(screen.getByRole('dialog')).toBeTruthy();
  });

  it('adds a property with no visit to the quarter, then opens its visit to give it a day', () => {
    url.state = { quarter: '2026-4', tab: 'coverage', day: '', view: 'month', show: 'all' };
    const addToQuarter = { mutate: vi.fn(), isPending: false, variables: undefined };
    const success = vi.spyOn(toast, 'success');
    mount({ coverage: COVERAGE, addToQuarter });

    fireEvent.click(screen.getByRole('button', { name: 'Add to Q4 2026' }));

    expect(addToQuarter.mutate).toHaveBeenCalledWith({ planId: 'plan-1', buildingId: 'building-j' }, expect.anything());
    const { onSuccess } = addToQuarter.mutate.mock.calls[0]![1] as { onSuccess: (result: unknown) => void };
    act(() => onSuccess({ planId: 'plan-1', added: ['s1'], kept: [], carried: [] }));
    expect(success).toHaveBeenCalledWith('Added to Q4 2026', {
      description: 'Give it a day here, then publish the rest to book it in Jobber.',
    });
    expect(screen.getByRole('dialog')).toBeTruthy();
  });

  it('says when it moved the old lease’s visit to the new lease, and opens that visit', () => {
    url.state = { quarter: '2026-4', tab: 'coverage', day: '', view: 'month', show: 'all' };
    const addToQuarter = { mutate: vi.fn(), isPending: false, variables: undefined };
    const success = vi.spyOn(toast, 'success');
    mount({ coverage: COVERAGE, addToQuarter });

    fireEvent.click(screen.getByRole('button', { name: 'Add to Q4 2026' }));
    const { onSuccess } = addToQuarter.mutate.mock.calls[0]![1] as { onSuccess: (result: unknown) => void };
    act(() => onSuccess({ planId: 'plan-1', added: [], kept: [], carried: ['s1'] }));

    expect(success).toHaveBeenCalledWith('Moved to the new lease', {
      description: 'Give it a day here, then publish the rest: its Jobber visit gets the day and the new lease’s Details.',
    });
    expect(screen.getByRole('dialog')).toBeTruthy();
  });
});
