import type { AssignedStop, TechnicianAssignments } from '@texasrenters/shared';

import type { StoredJobberVisit } from '../src/integrations/jobber/jobber-day';
import {
  jobberWorkByTechnician,
  withJobberWork,
  type JobberMapWorkInput,
  type LinkedInspection,
} from '../src/integrations/jobber/jobber-map-work';

/**
 * The technician map beside Jobber (the office, 2026-12-03: "6 jobs on Jobber,
 * on the technician map only 2"). One technician's day as Jobber had it: two
 * move-ins at one address (one a reservice), a benefit package whose
 * inspection is done on an earlier day here, two maintenance work orders and
 * a sign placement. Invented streets and people.
 */

const DATE = '2026-12-03';
// All-day visits: Jobber still sends a startAt, 6 AM Texas.
const DAY_START = '2026-12-03T12:00:00Z';
const lastSync = new Date('2026-12-03T20:45:00Z');
const seen = new Date('2026-12-03T20:45:03Z');

const MOSES = { id: 't-moses', displayName: 'Moses R.', email: 'moses@example.test' };
const AMY = { id: 't-amy', displayName: 'Amy W.', email: 'amy@example.test' };

const onMoses = { nodes: [{ id: 'j-moses', email: { raw: 'Moses@Example.test' }, name: { full: 'Moses R.' } }] };

function visit(
  id: string,
  over: Omit<Partial<StoredJobberVisit>, 'payload'> & { payload?: Partial<NonNullable<StoredJobberVisit['payload']>> } = {},
): StoredJobberVisit {
  const { payload, ...rest } = over;
  return {
    jobberVisitId: id,
    status: 'IMPORTED',
    failureMessage: null,
    inspectionId: null,
    lastAttemptAt: seen,
    ...rest,
    payload: {
      id,
      title: 'Visit',
      startAt: DAY_START,
      endAt: null,
      completedAt: null,
      allDay: true,
      assignedUsers: onMoses,
      property: { id: `jp-${id}`, address: { street1: `${id} Street` } },
      ...payload,
    } as NonNullable<StoredJobberVisit['payload']>,
  };
}

const linked = (over: Partial<LinkedInspection> & { id: string }): LinkedInspection => ({
  status: 'SCHEDULED',
  date: DATE,
  technicianId: MOSES.id,
  technicianName: MOSES.displayName,
  ...over,
});

const MOVE_IN = visit('v-move-in', {
  inspectionId: 'i-move-in',
  payload: { title: '100 Finch Ct - Move in Inspection', property: { id: 'jp-finch', address: { street1: '100 Finch Ct' } } },
});
const RESERVICE = visit('v-reservice', {
  inspectionId: 'i-reservice',
  payload: {
    title: '100 Finch Ct - Zone 3 - Move in inspection',
    completedAt: '2026-12-03T21:10:00Z',
    property: { id: 'jp-finch', address: { street1: '100 Finch Ct' } },
  },
});
const PACKAGE = visit('v-package', {
  inspectionId: 'i-package',
  payload: { title: '200 Valley Trl - Q4 Tenant Benefit Package', completedAt: '2026-12-03T18:50:00Z', property: { id: 'jp-valley', address: { street1: '200 Valley Trl' } } },
});
const TURNOVER = visit('v-turnover', {
  status: 'SKIPPED_NOT_SYNCED',
  payload: { title: '300 Drum St - Zone 4 - Turnover - #44001', job: { id: 'job-1', jobNumber: 21084 } as never, property: { id: 'jp-drum', address: { street1: '300 Drum St' } } },
});
const MAINTENANCE = visit('v-maintenance', {
  status: 'SKIPPED_NOT_SYNCED',
  payload: { title: '400 Palm St - General Maintenance - #44002', property: { id: 'jp-palm', address: { street1: '400 Palm St' } } },
});
const SIGN = visit('v-sign', {
  status: 'SKIPPED_COMPLETE',
  payload: { title: '500 Meadow Dr - Place S/SS/LB', completedAt: '2026-12-03T17:27:00Z', property: { id: 'jp-meadow', address: { street1: '500 Meadow Dr' } } },
});

function input(over: Partial<JobberMapWorkInput> = {}): JobberMapWorkInput {
  return {
    date: DATE,
    visits: [MOVE_IN, RESERVICE, PACKAGE, TURNOVER, MAINTENANCE, SIGN],
    technicians: [MOSES, AMY],
    linked: new Map([
      ['i-move-in', linked({ id: 'i-move-in' })],
      ['i-reservice', linked({ id: 'i-reservice', status: 'IN_PROGRESS' })],
      ['i-package', linked({ id: 'i-package', status: 'COMPLETED', date: '2026-11-25', technicianId: AMY.id, technicianName: AMY.displayName })],
    ]),
    buildingOfProperty: new Map([
      ['jp-finch', 'b-finch'],
      ['jp-valley', 'b-valley'],
      ['jp-drum', 'b-drum'],
    ]),
    lastCompletedSyncStartedAt: lastSync,
    ...over,
  };
}

const stop = (inspectionId: string, propertyName: string): AssignedStop => ({
  inspectionId,
  buildingId: 'b-finch',
  propertyName,
  inspectionType: 'MOVE_IN',
  status: 'SCHEDULED',
  finishedAt: null,
});

/** The map's roster as it was: his two move-ins, nothing else. */
const ROSTER: TechnicianAssignments[] = [
  { technicianId: MOSES.id, displayName: MOSES.displayName, stops: [stop('i-move-in', '100 Finch Ct'), stop('i-reservice', '100 Finch Ct')] },
];

describe("a technician's day on the map beside Jobber's", () => {
  it('lists every visit Jobber has them on, six as Jobber has six', () => {
    const work = jobberWorkByTechnician(input());

    expect(work.get(MOSES.id)?.visits.map((entry) => entry.jobberVisitId)).toEqual([
      'v-move-in',
      'v-reservice',
      'v-package',
      'v-turnover',
      'v-maintenance',
      'v-sign',
    ]);
  });

  it('adds the four that are not his stops here, each with why', () => {
    const [moses] = withJobberWork(ROSTER, jobberWorkByTechnician(input()));

    expect(moses!.stops).toHaveLength(2);
    expect(moses!.jobberOnly).toEqual([
      expect.objectContaining({
        jobberVisitId: 'v-package',
        inspectionId: 'i-package',
        buildingId: 'b-valley',
        propertyName: '200 Valley Trl',
        completed: true,
        why: 'In the app on November 25',
      }),
      expect.objectContaining({
        jobberVisitId: 'v-turnover',
        inspectionId: null,
        buildingId: 'b-drum',
        propertyName: '300 Drum St',
        title: '300 Drum St - Zone 4 - Turnover - #44001',
        jobNumber: '21084',
        completed: false,
        why: 'Not an inspection, so not in the app',
      }),
      expect.objectContaining({
        jobberVisitId: 'v-maintenance',
        buildingId: null,
        propertyName: '400 Palm St',
        why: 'Not an inspection, so not in the app',
      }),
      expect.objectContaining({
        jobberVisitId: 'v-sign',
        propertyName: '500 Meadow Dr',
        completed: true,
        why: 'Completed in Jobber before the sync saw it',
      }),
    ]);
  });

  it('says whose it is when the inspection here is with somebody else', () => {
    const [moses] = withJobberWork(
      [{ ...ROSTER[0]!, stops: [stop('i-move-in', '100 Finch Ct')] }],
      jobberWorkByTechnician(
        input({
          linked: new Map([
            ['i-move-in', linked({ id: 'i-move-in' })],
            ['i-reservice', linked({ id: 'i-reservice', technicianId: AMY.id, technicianName: AMY.displayName })],
          ]),
        }),
      ),
    );

    expect(moses!.jobberOnly?.find((entry) => entry.jobberVisitId === 'v-reservice')?.why).toBe('In the app for Amy W.');
  });

  it('says when the inspection here was cancelled', () => {
    const work = jobberWorkByTechnician(
      input({ linked: new Map([['i-move-in', linked({ id: 'i-move-in', status: 'CANCELLED' })]]) }),
    );

    expect(work.get(MOSES.id)?.visits.find((entry) => entry.jobberVisitId === 'v-move-in')?.why).toBe(
      'Cancelled in the app, still in Jobber',
    );
  });

  it('puts somebody with Jobber work alone on the day', () => {
    const roster = withJobberWork([], jobberWorkByTechnician(input({ visits: [TURNOVER] })));

    expect(roster).toEqual([
      { technicianId: MOSES.id, displayName: MOSES.displayName, stops: [], jobberOnly: [expect.objectContaining({ jobberVisitId: 'v-turnover' })] },
    ]);
  });

  it('leaves a roster entry as it was when Jobber has nothing more', () => {
    const roster = withJobberWork(ROSTER, jobberWorkByTechnician(input({ visits: [MOVE_IN, RESERVICE] })));

    expect(roster).toEqual(ROSTER);
  });

  it('lists a shared visit under each technician on it', () => {
    const shared = visit('v-shared', {
      status: 'SKIPPED_NOT_SYNCED',
      payload: {
        assignedUsers: {
          nodes: [...onMoses.nodes, { id: 'j-amy', email: { raw: 'amy@example.test' }, name: { full: 'Amy W.' } }],
        },
      },
    });

    const work = jobberWorkByTechnician(input({ visits: [shared] }));

    expect([...work.keys()].sort()).toEqual([AMY.id, MOSES.id].sort());
  });

  it('leaves out a visit Jobber has on another day', () => {
    const work = jobberWorkByTechnician(input({ visits: [visit('v-next', { payload: { startAt: '2026-12-04T12:00:00Z' } })] }));

    expect(work.size).toBe(0);
  });

  it('leaves out a visit the last completed sync did not see: gone from Jobber', () => {
    const gone = visit('v-gone', { lastAttemptAt: new Date('2026-12-03T19:00:00Z') });

    expect(jobberWorkByTechnician(input({ visits: [gone] })).size).toBe(0);
    // With no completed run there is no basis to call it gone.
    expect(jobberWorkByTechnician(input({ visits: [gone], lastCompletedSyncStartedAt: null })).size).toBe(1);
  });

  it('leaves out people Jobber names who are not technicians here', () => {
    const office = visit('v-office', {
      payload: { assignedUsers: { nodes: [{ id: 'j-x', email: { raw: 'office@example.test' }, name: { full: 'Office' } }] } },
    });

    expect(jobberWorkByTechnician(input({ visits: [office] })).size).toBe(0);
  });
});
