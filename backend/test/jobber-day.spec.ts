import { wholeAddress } from '../src/integrations/jobber/jobber-day.service';
import { workOrderStanding } from '../src/work-orders/work-order-standing';
import {
  compareJobberDay,
  type DayInput,
  type DayInspection,
  type StoredJobberVisit,
} from '../src/integrations/jobber/jobber-day';

/**
 * "Today against Jobber" (console-development, 2026-10-09): the console's
 * inspections beside the Jobber visits the sync last stored, for one Texas day.
 * Invented streets and people throughout.
 */

const DATE = '2026-10-09';
// 9:00 AM and 1:00 PM in Texas (CDT, UTC-5) on the day.
const NINE = '2026-10-09T14:00:00Z';
const ONE_PM = '2026-10-09T18:00:00Z';
const TWO_THIRTY = '2026-10-09T19:30:00Z';

const MOSES = { id: 't-moses', displayName: 'Moses R.', email: 'moses@example.test' };
const AMY = { id: 't-amy', displayName: 'Amy W.', email: 'amy@example.test' };

/** The start of the last run that read the whole window. */
const lastCompletedSyncStartedAt = new Date('2026-10-09T13:55:00Z');
const seen = new Date('2026-10-09T13:56:00Z');

function inspection(over: Partial<DayInspection> = {}): DayInspection {
  return {
    id: 'insp-1',
    status: 'SCHEDULED',
    inspectionType: 'OCCUPIED',
    scheduledStartAt: new Date(NINE),
    jobberVisitId: 'v-1',
    property: '1204 Cedar Hollow Dr',
    technician: MOSES,
    waitingKinds: [],
    ...over,
  };
}

function visit(
  over: Omit<Partial<StoredJobberVisit>, 'payload'> & {
    payload?: Partial<NonNullable<StoredJobberVisit['payload']>> | null;
  } = {},
): StoredJobberVisit {
  const { payload, ...rest } = over;
  return {
    jobberVisitId: 'v-1',
    status: 'IMPORTED',
    failureMessage: null,
    inspectionId: 'insp-1',
    lastAttemptAt: seen,
    ...rest,
    payload:
      payload === null
        ? null
        : {
            id: rest.jobberVisitId ?? 'v-1',
            title: 'Occupied Inspection',
            startAt: NINE,
            endAt: null,
            completedAt: null,
            allDay: false,
            assignedUsers: { nodes: [{ id: 'j-moses', email: { raw: 'Moses@Example.test' }, name: { full: 'Moses Rodriguez' } }] },
            property: { id: 'jp-1', address: { street1: '1204 Cedar Hollow Dr' } },
            ...payload,
          },
  };
}

function day(over: Partial<DayInput> = {}) {
  return compareJobberDay({
    date: DATE,
    inspections: [inspection()],
    visits: [visit()],
    linkedElsewhere: new Map(),
    technicians: [MOSES, AMY],
    connection: { connected: true, lastSyncCompletedAt: new Date('2026-10-09T13:57:00Z'), lastCompletedSyncStartedAt },
    pushesEnabled: true,
    ...over,
  });
}

describe('a day against Jobber', () => {
  it("says whether the Schedule's buttons that send to Jobber are on: off unless asked", () => {
    expect(day().actionsEnabled).toBe(false);
    expect(day({ actionsEnabled: true }).actionsEnabled).toBe(true);
  });

  it('matches when the day, the time and the person agree (email case aside)', () => {
    const result = day();

    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]).toMatchObject({ state: 'MATCHES', differences: [] });
    expect(result.technicians[0]).toMatchObject({ technicianId: 't-moses', here: 1, inJobber: 1, differences: 0 });
  });

  it("names a move-in made a move-out here as a move-out, while Jobber's copy still says move in (2026-12-17)", () => {
    const result = day({
      inspections: [inspection({ inspectionType: 'MOVE_OUT' })],
      visits: [visit({ payload: { title: 'Zone 2 - Move in inspection' } })],
    });
    expect(result.rows[0].jobber?.title).toBe('Zone 2 - Move out inspection');
    // Any other kind keeps Jobber's words as they are.
    expect(day().rows[0].jobber?.title).toBe('Occupied Inspection');
  });

  it('says the times when they differ, in Texas time', () => {
    const result = day({
      inspections: [inspection({ scheduledStartAt: new Date(ONE_PM) })],
      visits: [visit({ payload: { startAt: TWO_THIRTY } })],
    });

    expect(result.rows[0].state).toBe('TIME_DIFFERS');
    expect(result.rows[0].differences).toEqual(['Here 1:00 PM, Jobber 2:30 PM']);
  });

  it('does not call a whole-day visit a different time', () => {
    const result = day({ visits: [visit({ payload: { startAt: TWO_THIRTY, allDay: true } })] });

    expect(result.rows[0].state).toBe('MATCHES');
  });

  it('names a different person, but reads nobody named in Jobber as no answer', () => {
    const other = day({ inspections: [inspection({ technician: AMY })] });
    expect(other.rows[0].state).toBe('TECHNICIAN_DIFFERS');
    expect(other.rows[0].differences[0]).toBe('Jobber has Moses R., here Amy W.');

    const nobody = day({ visits: [visit({ payload: { assignedUsers: { nodes: [] } } })] });
    expect(nobody.rows[0].state).toBe('MATCHES');
  });

  it('flags a visit Jobber puts on another day, by the Texas day of its start', () => {
    // 8:30 PM Texas on the 9th is the 10th in UTC: not a different day.
    const evening = day({ visits: [visit({ payload: { startAt: '2026-10-10T01:30:00Z', allDay: true } })] });
    expect(evening.rows[0].state).toBe('MATCHES');

    const moved = day({ visits: [visit({ payload: { startAt: '2026-10-12T14:00:00Z' } })] });
    expect(moved.rows[0].state).toBe('DAY_DIFFERS');
    expect(moved.rows[0].differences[0]).toBe('Jobber has it on Mon, Oct 12');
  });

  it('puts the most urgent first: cancelled here but open in Jobber', () => {
    const result = day({
      inspections: [
        inspection({ id: 'insp-2', jobberVisitId: 'v-2', property: '88 Lantern Bay Ct' }),
        inspection({ status: 'CANCELLED' }),
      ],
      visits: [visit(), visit({ jobberVisitId: 'v-2', inspectionId: 'insp-2' })],
    });

    expect(result.rows.map((row) => row.state)).toEqual(['CANCELLED_HERE', 'MATCHES']);
    // A cancelled inspection is not counted as work here.
    expect(result.technicians[0].here).toBe(1);
  });

  it('leaves out a cancelled inspection that Jobber has closed or dropped too', () => {
    expect(day({ inspections: [inspection({ status: 'CANCELLED' })], visits: [visit({ payload: { completedAt: ONE_PM } })] }).rows).toEqual([]);
    expect(day({ inspections: [inspection({ status: 'CANCELLED', jobberVisitId: null })], visits: [] }).rows).toEqual([]);
  });

  it('tells done-here-open-there from done-there-open-here', () => {
    expect(day({ inspections: [inspection({ status: 'TECHNICIAN_SUBMITTED' })] }).rows[0].state).toBe('DONE_HERE');
    expect(day({ visits: [visit({ payload: { completedAt: ONE_PM } })] }).rows[0].state).toBe('DONE_IN_JOBBER');
  });

  it('says when the last full sync no longer saw a linked visit', () => {
    const result = day({ visits: [visit({ lastAttemptAt: new Date('2026-10-08T10:00:00Z') })] });

    expect(result.rows[0].state).toBe('UNSEEN');
  });

  it('calls nothing gone before a run has read the whole window', () => {
    const result = day({
      visits: [visit({ lastAttemptAt: new Date('2026-10-08T10:00:00Z') })],
      connection: { connected: true, lastSyncCompletedAt: null, lastCompletedSyncStartedAt: null },
    });

    expect(result.rows[0].state).not.toBe('UNSEEN');
  });

  it("leaves off other work the last full run no longer read, and keeps what it did read (2026-12-10)", () => {
    // Visits the office unscheduled in the console are marked ignored and the
    // sync stops reading them. Mid-run they came back as 18 extra stops.
    const gone = visit({
      jobberVisitId: 'jv-gone',
      status: 'IGNORED',
      inspectionId: null,
      lastAttemptAt: new Date('2026-10-08T10:00:00Z'),
    });
    const kept = visit({ jobberVisitId: 'jv-kept', status: 'SKIPPED_NOT_SYNCED', inspectionId: null });
    const result = day({ inspections: [], visits: [gone, kept] });

    expect(result.otherWork.map((row) => row.jobberVisitId)).toEqual(['jv-kept']);
  });

  it('lists an inspection with no Jobber visit as not booked there', () => {
    const result = day({ inspections: [inspection({ jobberVisitId: null })], visits: [] });

    expect(result.rows[0]).toMatchObject({ state: 'NOT_IN_JOBBER', jobber: null });
    expect(result.technicians[0]).toMatchObject({ here: 1, inJobber: 0 });
  });

  it('does not call a walk whose visit went to its reservice not booked there', () => {
    // Its Jobber visit was reopened and moved to a later day, which booked the
    // reservice and handed the visit to it (2026-12-03).
    const result = day({
      inspections: [inspection({ jobberVisitId: null, status: 'COMPLETED', walkedAgain: true })],
      visits: [],
    });

    expect(result.rows[0]!.state).not.toBe('NOT_IN_JOBBER');
    expect(result.rows[0]!.differences).toEqual([]);
  });

  it('shows a Jobber-only visit with the reason it did not become one, under its Jobber person', () => {
    const result = day({
      inspections: [],
      visits: [
        visit({
          jobberVisitId: 'v-9',
          inspectionId: null,
          status: 'UNMATCHED_PROPERTY',
          payload: { assignedUsers: { nodes: [{ id: 'j-amy', email: { raw: 'amy@example.test' }, name: { full: 'Amy Wilson' } }] }, property: { id: 'jp-9', address: { street1: '806 Thistle Row' } } },
        }),
      ],
    });

    expect(result.rows[0]).toMatchObject({
      state: 'ONLY_IN_JOBBER',
      property: '806 Thistle Row',
      technicianId: 't-amy',
      importNote: 'Its Jobber property is not linked to a property here yet',
    });
    expect(result.technicians[0]).toMatchObject({ technicianId: 't-amy', here: 0, inJobber: 1 });
  });

  it('keeps work that is not an inspection apart, so the counts still add up', () => {
    const result = day({
      inspections: [],
      visits: [visit({ jobberVisitId: 'v-7', inspectionId: null, status: 'SKIPPED_NOT_SYNCED', failureMessage: 'Not named as an inspection', payload: { title: 'Pick up Traps' } })],
    });

    expect(result.rows).toEqual([]);
    expect(result.otherWork).toEqual([
      expect.objectContaining({ title: 'Pick up Traps', reason: 'Not named as an inspection', technician: 'Moses R.' }),
    ]);
  });

  it("files work that is not an inspection under its technician here, with Jobber's tick, so the calendar can draw it (2026-11-25)", () => {
    const result = day({
      inspections: [],
      visits: [
        visit({ jobberVisitId: 'v-7', inspectionId: null, status: 'SKIPPED_NOT_SYNCED', payload: { title: 'General Maintenance - WO#44805' } }),
        visit({
          jobberVisitId: 'v-8',
          inspectionId: null,
          status: 'SKIPPED_COMPLETE',
          payload: { title: 'Key information', completedAt: ONE_PM, assignedUsers: { nodes: [] } },
        }),
      ],
    });

    expect(result.otherWork).toEqual([
      expect.objectContaining({ jobberVisitId: 'v-7', technicianId: 't-moses', completed: false }),
      expect.objectContaining({ jobberVisitId: 'v-8', technicianId: null, completed: true }),
    ]);
  });

  describe('a visit with two people on it (2026-11-25)', () => {
    const both = { nodes: [
      { id: 'j-moses', email: { raw: 'moses@example.test' }, name: { full: 'Moses Rodriguez' } },
      { id: 'j-amy', email: { raw: 'amy@example.test' }, name: { full: 'Amy Wilson' } },
    ] };

    it("is with both, as Jobber's calendar has it, and counts for both", () => {
      const result = day({ visits: [visit({ payload: { assignedUsers: both } })] });

      expect(result.rows[0]).toMatchObject({ state: 'MATCHES', technicianId: 't-moses', technicianIds: ['t-moses', 't-amy'] });
      expect(result.technicians.find((person) => person.technicianId === 't-amy')).toMatchObject({ here: 0, inJobber: 1 });
      expect(result.technicians.find((person) => person.technicianId === 't-moses')).toMatchObject({ here: 1, inJobber: 1 });
    });

    it('keeps the person here first when Jobber also names someone else', () => {
      const result = day({ inspections: [inspection({ technician: AMY })], visits: [visit({ payload: { assignedUsers: both } })] });

      expect(result.rows[0]).toMatchObject({ technicianId: 't-amy', technicianIds: ['t-amy', 't-moses'] });
    });

    it('files Jobber work under both, and names both among the day\'s technicians', () => {
      const result = day({
        inspections: [],
        visits: [visit({ jobberVisitId: 'v-7', inspectionId: null, status: 'SKIPPED_NOT_SYNCED', payload: { title: 'Key information', assignedUsers: both } })],
      });

      expect(result.otherWork[0]).toMatchObject({ technicianId: 't-moses', technicianIds: ['t-moses', 't-amy'] });
      expect(result.technicians.map((person) => person.name)).toEqual(expect.arrayContaining(['Moses R.', 'Amy W.']));
    });

    /** The office, 2026-12-03, after a visit was dragged in Jobber from Amy to Moses: "it duplicates here, there are two sitella now". */
    it("is in Jobber's column only when Jobber names somebody else, and still says the two differ", () => {
      const result = day({ inspections: [inspection({ technician: AMY })] });

      expect(result.rows).toHaveLength(1);
      // Who this app has is unchanged; where the card is drawn is Jobber's.
      expect(result.rows[0]).toMatchObject({ technicianId: 't-amy', technicianIds: ['t-moses'], state: 'TECHNICIAN_DIFFERS' });
    });

    it('stays with the person here when Jobber names nobody, or has the visit on another day', () => {
      const nobody = day({ inspections: [inspection({ technician: AMY })], visits: [visit({ payload: { assignedUsers: { nodes: [] } } })] });
      expect(nobody.rows[0]).toMatchObject({ technicianIds: ['t-amy'] });

      const moved = day({ inspections: [inspection({ technician: AMY })], visits: [visit({ payload: { startAt: '2026-11-09T19:00:00.000Z' } })] });
      expect(moved.rows[0]).toMatchObject({ state: 'DAY_DIFFERS', technicianIds: ['t-amy'] });
    });

    it('names everybody as the team, with work on the day or not', () => {
      const result = day({ inspections: [], visits: [] });
      expect(result.technicians).toEqual([]);
      expect(result.team).toEqual([
        { technicianId: 't-moses', name: 'Moses R.' },
        { technicianId: 't-amy', name: 'Amy W.' },
      ]);
    });

    it('is with nobody here when Jobber names nobody this app knows', () => {
      const result = day({ inspections: [], visits: [visit({ inspectionId: null, status: 'UNMATCHED_PROPERTY', payload: { assignedUsers: { nodes: [] } } })] });

      expect(result.rows[0]).toMatchObject({ technicianId: null, technicianIds: [] });
    });
  });

  it("carries what Jobber's visit popup shows -- the job number, the Details, the whole address -- and its place in the day's dragged order (2026-11-25)", () => {
    const jobberSide = {
      title: '74 San Simeon Dr - 74 San Simeon - Zone 3 - General Maintenance - #44524',
      instructions: 'Hose bib on the left side of house needs to be replaced.',
      job: { id: 'job-1', jobNumber: 20907 },
      overrideOrder: 16,
      property: { id: 'jp-7', address: { street1: '74 San Simeon Dr', street2: null, city: 'Manvel', province: 'TX', postalCode: '77578-3287' } },
    };
    const result = day({
      visits: [
        visit({ payload: jobberSide }),
        visit({ jobberVisitId: 'v-7', inspectionId: null, status: 'SKIPPED_NOT_SYNCED', payload: jobberSide }),
      ],
    });

    const extras = {
      jobNumber: '20907',
      details: 'Hose bib on the left side of house needs to be replaced.',
      address: '74 San Simeon Dr, Manvel, TX 77578-3287',
      // Where the office dragged it among the day's Anytime work (2026-11-25).
      order: 16,
    };
    expect(result.rows[0].jobber).toMatchObject(extras);
    expect(result.otherWork[0]).toMatchObject(extras);
  });

  it('reads a Jobber visit of the day whose inspection is on another day here', () => {
    const result = day({
      inspections: [],
      visits: [visit({ inspectionId: 'insp-elsewhere' })],
      linkedElsewhere: new Map([['insp-elsewhere', { date: '2026-10-13', status: 'SCHEDULED', property: '17 Willow Crest Way', technicianId: 't-moses' }]]),
    });

    expect(result.rows[0]).toMatchObject({ state: 'DAY_DIFFERS', property: '17 Willow Crest Way', inspectionId: 'insp-elsewhere' });
    expect(result.rows[0].differences[0]).toBe('Here on Tue, Oct 13, Jobber on this day');
  });

  it('marks a row whose change of ours is still waiting to go to Jobber', () => {
    const result = day({ inspections: [inspection({ waitingKinds: ['VISIT_RESCHEDULE'] })] });

    expect(result.rows[0].waitingToSend).toBe(true);
  });

  it("carries the inspection's job, so the Schedule draws one card a job (2026-11-20)", () => {
    const job = { id: 'job-1', number: 'J-00042', title: 'Occupied + HVAC', kinds: ['HVAC', 'OCCUPIED'] };
    const result = day({ inspections: [inspection({ job })] });

    expect(result.rows[0].job).toEqual(job);
  });

  it('leaves the job empty for a visit booked before jobs, and for one only Jobber has', () => {
    expect(day().rows[0].job).toBeNull();
    const jobberOnly = day({ inspections: [], visits: [visit({ inspectionId: null, status: 'REJECTED' })] });
    expect(jobberOnly.rows[0].job).toBeUndefined();
  });
});

describe("a work order's approval (2026-11-26)", () => {
  it("is not approved only when the maintenance app sent it unapproved and nobody has approved it since", () => {
    const unapproved = { work_order: { approved_date: null, cost_estimate: null }, approval: { rule: 'sent_unapproved' } };
    expect(workOrderStanding(unapproved)).toMatchObject({ approved: false, estimate: null, emergency: false });
    expect(workOrderStanding({ ...unapproved, work_order: { approved_date: '2026-12-03T15:30:00+00:00', cost_estimate: 240 } })).toMatchObject({
      approved: true,
      estimate: 240,
      emergency: false,
    });
    // Sent under the maintenance app's own rules -- under the threshold, an emergency -- it is ready, approved date or not.
    expect(workOrderStanding({ work_order: { approved_date: null, cost_estimate: 120 }, approval: { rule: 'under_threshold' } })).toMatchObject({
      approved: true,
      estimate: 120,
      emergency: false,
    });
    expect(workOrderStanding({ work_order: { approved_date: null, cost_estimate: null } }).approved).toBe(true);
  });

  it('carries the day the maintenance app asked for: entry allowed, else to be finished by, else none (2026-12-23)', () => {
    const asked = (work_order: Record<string, unknown>) => workOrderStanding({ work_order }).requestedDay;
    expect(asked({ date_to_enter: '2026-12-26T00:00:00+00:00', scheduled_end_date: '2026-12-30T00:00:00+00:00' })).toBe('2026-12-26');
    expect(asked({ date_to_enter: null, scheduled_end_date: '2026-12-30T00:00:00+00:00' })).toBe('2026-12-30');
    expect(asked({ date_to_enter: null, scheduled_end_date: null })).toBeNull();
    expect(asked({ date_to_enter: 'soon' })).toBeNull();
    expect(workOrderStanding(null).requestedDay).toBeNull();
  });

  it('is an emergency only when the maintenance app marked it one (2026-12-01)', () => {
    expect(workOrderStanding({ work_order: { is_emergency: true } }).emergency).toBe(true);
    // Not a missing mark, not a word, not a hand-off that never arrived.
    expect(workOrderStanding({ work_order: { is_emergency: null } }).emergency).toBe(false);
    expect(workOrderStanding({ work_order: { is_emergency: 'true' } }).emergency).toBe(false);
    expect(workOrderStanding(null).emergency).toBe(false);
  });

  it("carries it on the work order's row, and on nothing else", () => {
    const result = day({
      inspections: [inspection({ workOrder: { approved: false, estimate: null, emergency: false } }), inspection({ id: 'insp-2', jobberVisitId: null })],
    });
    expect(result.rows.find((row) => row.inspectionId === 'insp-1')?.workOrder).toEqual({ approved: false, estimate: null, emergency: false });
    expect(result.rows.find((row) => row.inspectionId === 'insp-2')?.workOrder).toBeNull();
  });
});

describe("where a day's visits are on the map (2026-11-26)", () => {
  const buildingOfProperty = new Map([
    ['jp-1', 'b-cedar'],
    ['jp-9', 'b-thistle'],
  ]);

  it("puts an inspection at its own building, and Jobber's visits at the building their property is linked to", () => {
    const result = day({
      inspections: [inspection({ buildingId: 'b-own' })],
      visits: [
        visit(),
        visit({ jobberVisitId: 'v-9', inspectionId: null, payload: { property: { id: 'jp-9', address: { street1: '806 Thistle Row' } } } }),
        visit({
          jobberVisitId: 'v-w',
          inspectionId: null,
          status: 'SKIPPED_NOT_SYNCED',
          payload: { property: { id: 'jp-1', address: { street1: '1204 Cedar Hollow Dr' } } },
        }),
      ],
      buildingOfProperty,
    });

    expect(result.rows.find((row) => row.inspectionId === 'insp-1')?.buildingId).toBe('b-own');
    expect(result.rows.find((row) => row.jobberVisitId === 'v-9')?.buildingId).toBe('b-thistle');
    expect(result.otherWork[0].buildingId).toBe('b-cedar');
  });

  it('leaves a visit off the map when its property is linked to no building', () => {
    const result = day({
      inspections: [],
      visits: [visit({ jobberVisitId: 'v-x', inspectionId: null, payload: { property: { id: 'jp-unlinked', address: { street1: '1 Nowhere Ln' } } } })],
      buildingOfProperty,
    });
    expect(result.rows[0].buildingId).toBeNull();
  });
});

describe('a work order and the Jobber visit it follows (2026-12-04)', () => {
  const workOrder = inspection({
    id: 'wo-1',
    inspectionType: 'MAINTENANCE',
    jobberVisitId: 'v-wo',
    workOrder: { approved: true, estimate: null, emergency: false },
  });
  const followedVisit = (over: Parameters<typeof visit>[0] = {}) =>
    visit({
      jobberVisitId: 'v-wo',
      status: 'SKIPPED_NOT_SYNCED',
      failureMessage: 'Not named as an inspection',
      inspectionId: 'wo-1',
      ...over,
      payload: { title: '1204 Cedar Hollow Dr - General Maintenance - #40001', ...over.payload },
    });

  it('is one card, compared like an inspection, and not other work as well', () => {
    const result = day({ inspections: [workOrder], visits: [followedVisit()] });

    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]).toMatchObject({ inspectionId: 'wo-1', jobberVisitId: 'v-wo', state: 'MATCHES' });
    expect(result.otherWork).toEqual([]);
  });

  it('says when Jobber has it done and it is still open here', () => {
    const result = day({
      inspections: [{ ...workOrder, status: 'IN_PROGRESS' }],
      visits: [followedVisit({ payload: { completedAt: ONE_PM } })],
    });

    expect(result.rows[0].state).toBe('DONE_IN_JOBBER');
  });

  it("reads its visit as on another day here when a technician started it on its own day", () => {
    const result = day({
      inspections: [],
      visits: [followedVisit()],
      linkedElsewhere: new Map([
        ['wo-1', { date: '2026-10-08', status: 'IN_PROGRESS', property: '1204 Cedar Hollow Dr', technicianId: 't-moses' }],
      ]),
    });

    expect(result.otherWork).toEqual([]);
    expect(result.rows[0]).toMatchObject({ state: 'DAY_DIFFERS', inspectionId: 'wo-1', jobberVisitId: 'v-wo' });
    expect(result.rows[0].differences[0]).toBe('Here on Thu, Oct 8, Jobber on this day');
  });
});

/**
 * The office, 2026-12-21: "i want all pop up to be the same we cant rely on
 * jobber since we are trying to remove it". A visit Jobber does not have draws
 * the popup a Jobber visit does, from what this app itself holds.
 */
describe("what this app knows of a visit, for its popup (2026-12-21)", () => {
  it('carries the office’s notes and the whole address on a visit Jobber does not have', () => {
    const [row] = day({
      inspections: [
        inspection({ jobberVisitId: null, details: 'Water is not getting hot', address: '12 Sample St, Houston, TX 77002' }),
      ],
      visits: [],
    }).rows;

    expect(row.jobber).toBeNull();
    expect(row.here).toMatchObject({ details: 'Water is not getting hot', address: '12 Sample St, Houston, TX 77002' });
    // No title of its own until the office gives it one (2026-12-22): it goes by its job or its property.
    expect(row.here?.title ?? null).toBeNull();
    const named = day({ inspections: [inspection({ jobberVisitId: null, title: 'Water heater - second look' })], visits: [] });
    expect(named.rows[0]!.here).toMatchObject({ title: 'Water heater - second look' });
  });

  it('says null, not nothing, for a visit with neither', () => {
    const [row] = day({ inspections: [inspection({ jobberVisitId: null })], visits: [] }).rows;
    expect(row.here).toMatchObject({ details: null, address: null });
  });

  it('writes a building’s address on one line, and none with no street', () => {
    expect(wholeAddress({ addressLine1: ' 12 Sample St ', city: 'Houston', state: 'TX', postalCode: '77002' })).toBe(
      '12 Sample St, Houston, TX 77002',
    );
    expect(wholeAddress({ addressLine1: '12 Sample St', city: null, state: null, postalCode: null })).toBe('12 Sample St');
    expect(wholeAddress({ addressLine1: null, city: 'Houston', state: 'TX', postalCode: '77002' })).toBeNull();
    expect(wholeAddress(null)).toBeNull();
  });
});
