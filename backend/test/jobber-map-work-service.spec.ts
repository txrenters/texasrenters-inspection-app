import { JobberDayService } from '../src/integrations/jobber/jobber-day.service';

/**
 * The technician map's read of Jobber's day (2026-12-03): what it loads, and
 * that it loads nothing else -- no call to Jobber, no geocoding, no route.
 * Invented streets and people.
 */

const MOSES = { id: 't-moses', displayName: 'Moses R.', email: 'moses@example.test' };
const seen = new Date('2026-12-03T20:45:03Z');

/** The connection as it stands while the 20:50 run is still going; the 20:45 run read the whole window. */
const midRun = {
  lastSyncStartedAt: new Date('2026-12-03T20:50:00Z'),
  lastSyncCompletedAt: new Date('2026-12-03T20:45:06Z'),
  lastCompletedSyncStartedAt: new Date('2026-12-03T20:45:00Z'),
};

function service({ visits = [] as unknown[], inspections = [] as unknown[], connection = midRun as object } = {}) {
  const prisma = {
    userProfile: { findMany: jest.fn().mockResolvedValue([MOSES]) },
    jobberConnection: { findUnique: jest.fn().mockResolvedValue(connection) },
    $queryRaw: jest.fn().mockResolvedValue((visits as Array<{ jobberVisitId: string }>).map((row) => ({ jobberVisitId: row.jobberVisitId }))),
    jobberVisitImport: { findMany: jest.fn().mockResolvedValue(visits) },
    jobberPropertyLink: {
      findMany: jest.fn().mockResolvedValue([{ jobberPropertyId: 'jp-drum', propertywareBuildingId: 'b-drum' }]),
    },
    inspection: { findMany: jest.fn().mockResolvedValue(inspections) },
  };
  const visitChanges = {
    movedOnto: jest.fn().mockResolvedValue([]),
    changes: jest.fn().mockResolvedValue([]),
    people: jest.fn().mockResolvedValue([]),
  };
  const days = new JobberDayService(prisma as never, visitChanges as never, {} as never, {} as never);
  return { days, prisma };
}

const stored = (id: string, over: Record<string, unknown> = {}, payload: Record<string, unknown> = {}) => ({
  jobberVisitId: id,
  status: 'SKIPPED_NOT_SYNCED',
  failureMessage: null,
  inspectionId: null,
  lastAttemptAt: seen,
  ...over,
  payload: {
    id,
    title: '300 Drum St - Zone 4 - Turnover - #44001',
    startAt: '2026-12-03T12:00:00Z',
    endAt: null,
    completedAt: null,
    allDay: true,
    assignedUsers: { nodes: [{ id: 'j-moses', email: { raw: 'moses@example.test' }, name: { full: 'Moses R.' } }] },
    property: { id: 'jp-drum', address: { street1: '300 Drum St' } },
    ...payload,
  },
});

describe("the technician map's read of Jobber's day", () => {
  it("files the day's stored visits under the technicians Jobber names", async () => {
    const { days } = service({ visits: [stored('v-turnover')] });

    const work = await days.jobberWorkByTechnician('org-1', new Date('2026-12-03T18:00:00Z'));

    expect(work.get(MOSES.id)).toEqual({
      displayName: MOSES.displayName,
      visits: [
        expect.objectContaining({
          jobberVisitId: 'v-turnover',
          buildingId: 'b-drum',
          propertyName: '300 Drum St',
          why: 'Not an inspection, so not in the app',
        }),
      ],
    });
  });

  it("reads a linked inspection's day and technician to say why", async () => {
    const { days, prisma } = service({
      visits: [stored('v-package', { status: 'IMPORTED', inspectionId: 'i-package' })],
      inspections: [
        {
          id: 'i-package',
          status: 'COMPLETED',
          scheduledAt: new Date('2026-11-25T00:00:00.000Z'),
          assignments: [{ technicianId: 't-amy', technician: { displayName: 'Amy W.' } }],
        },
      ],
    });

    const work = await days.jobberWorkByTechnician('org-1', new Date('2026-12-03T18:00:00Z'));

    expect(prisma.inspection.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { organizationId: 'org-1', id: { in: ['i-package'] } } }),
    );
    expect(work.get(MOSES.id)?.visits[0]?.why).toBe('In the app on November 25');
  });

  it('reads nothing more when Jobber has no visit on the day', async () => {
    const { days, prisma } = service();

    const work = await days.jobberWorkByTechnician('org-1', new Date('2026-12-03T18:00:00Z'));

    expect(work.size).toBe(0);
    expect(prisma.jobberVisitImport.findMany).not.toHaveBeenCalled();
    expect(prisma.inspection.findMany).not.toHaveBeenCalled();
  });

  it('while a run is going, leaves off a visit the last full run did not read (2026-12-10)', async () => {
    // On production a day of 4 visits showed as 22 until the run finished:
    // visits unscheduled in the console, ignored here and read no more.
    const { days } = service({
      visits: [
        stored('v-turnover'),
        stored('v-unscheduled', { status: 'IGNORED', lastAttemptAt: new Date('2026-12-02T15:00:00Z') }),
      ],
    });

    const work = await days.jobberWorkByTechnician('org-1', new Date('2026-12-03T18:00:00Z'));

    expect(work.get(MOSES.id)?.visits.map((visit) => visit.jobberVisitId)).toEqual(['v-turnover']);
  });

  it('keeps every stored visit until a run has read the whole window', async () => {
    const { days } = service({
      visits: [stored('v-turnover', { lastAttemptAt: new Date('2026-12-02T15:00:00Z') })],
      connection: { lastSyncStartedAt: new Date('2026-12-03T20:50:00Z'), lastSyncCompletedAt: null, lastCompletedSyncStartedAt: null },
    });

    const work = await days.jobberWorkByTechnician('org-1', new Date('2026-12-03T18:00:00Z'));

    expect(work.get(MOSES.id)?.visits).toHaveLength(1);
  });
});

/**
 * The same stored visits as places a technician's hours are read against
 * (2026-12-10). A day is read again weeks later, so a visit the last sync did
 * not touch is still one of its places.
 */
describe("a technician's Jobber visits as places", () => {
  it('lists each visit with its property here and its linked inspection', async () => {
    const { days } = service({ visits: [stored('v-turnover', { inspectionId: 'insp-7' })] });

    const places = await days.jobberPlacesOn('org-1', new Date('2026-12-03T18:00:00Z'));

    expect(places.get('t-moses')).toEqual([
      {
        jobberVisitId: 'v-turnover',
        inspectionId: 'insp-7',
        buildingId: 'b-drum',
        title: '300 Drum St - Zone 4 - Turnover - #44001',
        jobNumber: null,
        completed: false,
      },
    ]);
  });

  it('keeps a visit the last sync did not touch', async () => {
    const { days } = service({ visits: [stored('v-old', { lastAttemptAt: new Date('2026-11-01T00:00:00Z') })] });

    const places = await days.jobberPlacesOn('org-1', new Date('2026-12-03T18:00:00Z'));

    expect(places.get('t-moses')!.map((place) => place.jobberVisitId)).toEqual(['v-old']);
  });

  it('reads nothing more for a day with no visits', async () => {
    const { days, prisma } = service();

    const places = await days.jobberPlacesOn('org-1', new Date('2026-12-03T18:00:00Z'));

    expect(places.size).toBe(0);
    expect(prisma.jobberVisitImport.findMany).not.toHaveBeenCalled();
  });
});
