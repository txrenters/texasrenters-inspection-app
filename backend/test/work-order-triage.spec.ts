import { InspectionStatus, WorkOrderTriageOutcome } from '@prisma/client';
import { UserRole } from '@texasrenters/shared';

import type { AuthenticatedUser } from '../src/common/auth';
import type { WorkOrderHandoff } from '../src/work-orders/work-order-handoff.schema';
import {
  parseReading,
  triageText,
  WorkOrderTriageService,
} from '../src/work-orders/work-order-triage.service';

/**
 * Reading a work order and putting it on the technician who fits. People,
 * addresses and skills invented; the AI provider is a stubbed fetch.
 */

const ORGANIZATION = '10000000-0000-4000-8000-000000000001';
const VISIT = '30000000-0000-4000-8000-000000000001';

const machine: AuthenticatedUser = {
  id: 'client-1',
  authUserId: 'api-key',
  organizationId: ORGANIZATION,
  displayName: 'TX Maintenance',
  roles: [UserRole.PROPERTY_ADMIN],
  permissions: ['work-orders:manage'],
  mustChangePassword: false,
  principalType: 'API_KEY',
  apiClientId: 'client-1',
};

const catalog = [
  { id: 'skill-faucet', key: 'faucet-leak', label: 'Faucet Leak' },
  { id: 'skill-heater', key: 'water-heater', label: 'Water heater' },
];

function handoff(description = 'Kitchen faucet drips constantly'): WorkOrderHandoff {
  return {
    idempotency_key: 'tx-maintenance:work-order:2864',
    source_system: 'tx-maintenance',
    work_order: {
      id: 2864,
      number: 2864,
      is_crystal_creek: false,
      is_emergency: false,
      category: 'Plumbing',
      type: 'Repair',
      description,
      jobber: {},
    },
    property: null,
    outside_customer: null,
    occupied: true,
    tenants: [{ name: 'Pat Tenant', phone: '555-0100', email: 'pat@example.com' }],
    vendors: [],
    notes: [{ body: 'Tenant says it started Monday', is_private: false }],
  } as WorkOrderHandoff;
}

function aiAnswers(...answers: string[]) {
  const fetchMock = jest.fn();
  for (const answer of answers)
    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({
        content: [{ type: 'text', text: answer }],
        usage: { input_tokens: 10, output_tokens: 5 },
      }),
    });
  global.fetch = fetchMock as unknown as typeof fetch;
  return fetchMock;
}

type Pin = { latitude: number | null; longitude: number | null };
type Place = (Pin & { geofence?: Pin | null }) | null;
function harness(
  options: {
    assigned?: boolean;
    crew?: string[];
    grants?: { technicianId: string; skillId: string; level: string; note: string | null }[];
    /** Where the work order is. */
    at?: Place;
    /** Each technician's visits that day, and where. */
    day?: { technicianId: string; at: Place }[];
  } = {},
) {
  let triageRow: Record<string, unknown> | null = null;
  const prisma = {
    inspection: {
      findFirst: jest.fn(async () => ({
        status: InspectionStatus.SCHEDULED,
        scheduledAt: new Date('2026-11-24T00:00:00.000Z'),
        assignments: options.assigned ? [{ id: 'a-1' }] : [],
        workOrderTriage: triageRow,
        propertywareBuilding: options.at ?? null,
      })),
    },
    technicianSkill: { findMany: jest.fn(async () => catalog) },
    workOrderCrewMember: {
      findMany: jest.fn(async () => (options.crew ?? []).map((technicianId) => ({ technicianId }))),
    },
    userProfile: {
      findMany: jest.fn(async ({ where }: { where: { id?: { in: string[] } } }) =>
        [
          { id: 'tech-kevin', displayName: 'Kevin' },
          { id: 'tech-amy', displayName: 'Amy' },
        ].filter((technician) => !where.id || where.id.in.includes(technician.id)),
      ),
    },
    technicianSkillGrant: {
      findMany: jest.fn(async () =>
        options.grants ?? [{ technicianId: 'tech-kevin', skillId: 'skill-faucet', level: 'FULL', note: null }],
      ),
    },
    inspectionAssignment: {
      findMany: jest.fn(async () =>
        (options.day ?? []).map((stop) => ({
          technicianId: stop.technicianId,
          inspection: { propertywareBuilding: stop.at },
        })),
      ),
    },
    workOrderTriage: {
      upsert: jest.fn(async ({ create }: { create: Record<string, unknown> }) => {
        triageRow = create;
        return create;
      }),
    },
  };
  const admin = { autoAssignWorkOrder: jest.fn(async () => true) };
  const aiSettings = {
    resolve: jest.fn(async () => ({ provider: 'ANTHROPIC', modelId: 'claude-sonnet-5', apiKey: 'test' })),
    recordUsage: jest.fn(async () => undefined),
  };
  const service = new WorkOrderTriageService(prisma as never, admin as never, aiSettings as never);
  return { service, prisma, admin, aiSettings, row: () => triageRow };
}

describe('parseReading', () => {
  const keys = new Set(catalog.map((skill) => skill.key));

  it('keeps only skills in the catalog', () => {
    expect(
      parseReading('```json\n{"skills":["faucet-leak","roofing"],"scope":"MINOR","confidence":82,"summary":"Drip"}\n```', keys),
    ).toEqual({ skillKeys: ['faucet-leak'], scope: 'MINOR', confidence: 82, summary: 'Drip' });
  });

  it('refuses an answer that is not the agreed shape', () => {
    expect(parseReading('{"skills":["faucet-leak"],"scope":"HUGE","confidence":82}', keys)).toBeNull();
    expect(parseReading('I think a plumber', keys)).toBeNull();
  });
});

describe('triageText', () => {
  it('sends the problem, never the tenant', () => {
    const text = triageText(handoff());
    expect(text).toContain('Kitchen faucet drips constantly');
    expect(text).toContain('Tenant says it started Monday');
    expect(text).not.toMatch(/Pat Tenant|555-0100|pat@example\.com/);
  });
});

describe('WorkOrderTriageService', () => {
  const mode = process.env.WORK_ORDER_AUTO_ASSIGN;
  beforeEach(() => {
    process.env.WORK_ORDER_AUTO_ASSIGN = 'assign';
  });
  afterAll(() => {
    if (mode === undefined) delete process.env.WORK_ORDER_AUTO_ASSIGN;
    else process.env.WORK_ORDER_AUTO_ASSIGN = mode;
  });

  it('in the trial, names who it would assign and assigns nobody', async () => {
    delete process.env.WORK_ORDER_AUTO_ASSIGN;
    aiAnswers('{"skills":["faucet-leak"],"scope":"MINOR","confidence":90,"summary":"Dripping faucet"}');
    const { service, admin, row } = harness();
    await service.triage(machine, VISIT, handoff());
    expect(admin.autoAssignWorkOrder).not.toHaveBeenCalled();
    expect(row()).toMatchObject({
      outcome: WorkOrderTriageOutcome.SUGGESTED,
      technicianId: 'tech-kevin',
      reason: 'Would assign Kevin: Faucet Leak; minor job.',
    });
  });

  it('assigns the technician who fits', async () => {
    aiAnswers('{"skills":["faucet-leak"],"scope":"MINOR","confidence":90,"summary":"Dripping faucet"}');
    const { service, admin, row } = harness();
    await service.triage(machine, VISIT, handoff());
    expect(admin.autoAssignWorkOrder).toHaveBeenCalledWith(
      machine,
      VISIT,
      'tech-kevin',
      expect.objectContaining({ skills: ['faucet-leak'], scope: 'MINOR', mode: 'assign' }),
      { quiet: false },
    );
    expect(row()).toMatchObject({
      outcome: WorkOrderTriageOutcome.ASSIGNED,
      technicianId: 'tech-kevin',
      reason: 'Kevin: Faucet Leak; minor job.',
    });
  });

  it('in the calendar test, assigns the technician who fits -- quietly: not to Jobber, nobody told (2026-11-26)', async () => {
    process.env.WORK_ORDER_AUTO_ASSIGN = 'calendar';
    aiAnswers('{"skills":["faucet-leak"],"scope":"MINOR","confidence":90,"summary":"Dripping faucet"}');
    const { service, admin, row } = harness();
    await service.triage(machine, VISIT, handoff());
    expect(admin.autoAssignWorkOrder).toHaveBeenCalledWith(
      machine,
      VISIT,
      'tech-kevin',
      expect.objectContaining({ mode: 'calendar' }),
      { quiet: true },
    );
    expect(row()).toMatchObject({ outcome: WorkOrderTriageOutcome.ASSIGNED, technicianId: 'tech-kevin' });
  });

  it('leaves a work order sent before anyone approved it alone -- no reading, nobody picked -- until the approval comes (2026-11-26)', async () => {
    aiAnswers('{"skills":["faucet-leak"],"scope":"MINOR","confidence":90,"summary":"Dripping faucet"}');
    const { service, admin, row } = harness();
    const unapproved = {
      ...handoff(),
      approval: { rule: 'sent_unapproved', threshold: 300, estimate: null, problems: [] },
    } as unknown as WorkOrderHandoff;

    expect(await service.triage(machine, VISIT, unapproved)).toBeNull();
    expect(admin.autoAssignWorkOrder).not.toHaveBeenCalled();
    expect(row()).toBeNull();

    const approved = {
      ...unapproved,
      work_order: { ...unapproved.work_order, approved_date: '2026-12-03T15:30:00+00:00' },
    } as WorkOrderHandoff;
    await service.triage(machine, VISIT, approved);
    expect(admin.autoAssignWorkOrder).toHaveBeenCalled();
  });

  it('reads anything but "assign" or "calendar" as the trial', async () => {
    process.env.WORK_ORDER_AUTO_ASSIGN = 'yes';
    aiAnswers('{"skills":["faucet-leak"],"scope":"MINOR","confidence":90,"summary":"Dripping faucet"}');
    const { service, admin, row } = harness();
    await service.triage(machine, VISIT, handoff());
    expect(admin.autoAssignWorkOrder).not.toHaveBeenCalled();
    expect(row()).toMatchObject({ outcome: WorkOrderTriageOutcome.SUGGESTED });
  });

  describe('already working nearby (2026-11-25)', () => {
    const grants = [
      { technicianId: 'tech-kevin', skillId: 'skill-faucet', level: 'FULL', note: null },
      { technicianId: 'tech-amy', skillId: 'skill-faucet', level: 'FULL', note: null },
    ];
    // Downtown Houston; Amy's job is about 0.7 miles north, Kevin's 25 miles off.
    const workOrder = { latitude: 29.76, longitude: -95.37 };

    it('suggests the equally skilled technician already working close by, and says how close', async () => {
      delete process.env.WORK_ORDER_AUTO_ASSIGN;
      aiAnswers('{"skills":["faucet-leak"],"scope":"MINOR","confidence":90,"summary":"Dripping faucet"}');
      const { service, row, prisma } = harness({
        grants,
        at: workOrder,
        day: [
          { technicianId: 'tech-amy', at: { latitude: 29.77, longitude: -95.37 } },
          { technicianId: 'tech-amy', at: null },
          { technicianId: 'tech-kevin', at: { latitude: 30.1, longitude: -95.5 } },
        ],
      });

      await service.triage(machine, VISIT, handoff());

      expect(row()).toMatchObject({
        outcome: WorkOrderTriageOutcome.SUGGESTED,
        technicianId: 'tech-amy',
        reason: 'Would assign Amy: Faucet Leak; minor job; already working 0.7 mi away (2 jobs that day).',
      });
      // The visit being matched is not one of the day's stops.
      expect(prisma.inspectionAssignment.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: expect.objectContaining({ inspectionId: { not: VISIT } }) }),
      );
    });

    // The office gives a new address its place by hand, when no lookup knows it (2026-12-28).
    it('measures from and to a property whose only position is the one the office gave', async () => {
      delete process.env.WORK_ORDER_AUTO_ASSIGN;
      aiAnswers('{"skills":["faucet-leak"],"scope":"MINOR","confidence":90,"summary":"Dripping faucet"}');
      const byHand = (at: Pin): Place => ({ latitude: null, longitude: null, geofence: at });
      const { service, row, prisma } = harness({
        grants,
        at: byHand(workOrder),
        day: [
          { technicianId: 'tech-amy', at: byHand({ latitude: 29.77, longitude: -95.37 }) },
          { technicianId: 'tech-amy', at: null },
          { technicianId: 'tech-kevin', at: { latitude: 30.1, longitude: -95.5, geofence: null } },
        ],
      });

      await service.triage(machine, VISIT, handoff());

      expect(row()).toMatchObject({
        technicianId: 'tech-amy',
        reason: 'Would assign Amy: Faucet Leak; minor job; already working 0.7 mi away (2 jobs that day).',
      });
      const position = { latitude: true, longitude: true, geofence: { select: { latitude: true, longitude: true } } };
      expect(prisma.inspection.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({ select: expect.objectContaining({ propertywareBuilding: { select: position } }) }),
      );
      expect(prisma.inspectionAssignment.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ select: expect.objectContaining({ inspection: { select: { propertywareBuilding: { select: position } } } }) }),
      );
    });

    it('measures by the office’s position, not the looked-up one, where a property has both', async () => {
      delete process.env.WORK_ORDER_AUTO_ASSIGN;
      aiAnswers('{"skills":["faucet-leak"],"scope":"MINOR","confidence":90,"summary":"Dripping faucet"}');
      const { service, row } = harness({
        grants,
        at: { latitude: 30.1, longitude: -95.5, geofence: workOrder },
        day: [
          { technicianId: 'tech-amy', at: { latitude: 30.2, longitude: -95.6, geofence: { latitude: 29.77, longitude: -95.37 } } },
          { technicianId: 'tech-amy', at: null },
          // Beside the work order's looked-up pin, which is not where it is.
          { technicianId: 'tech-kevin', at: { latitude: 30.1, longitude: -95.5, geofence: null } },
        ],
      });

      await service.triage(machine, VISIT, handoff());

      expect(row()).toMatchObject({
        technicianId: 'tech-amy',
        reason: 'Would assign Amy: Faucet Leak; minor job; already working 0.7 mi away (2 jobs that day).',
      });
    });

    it('falls back to the lighter day when nobody is within ten miles', async () => {
      delete process.env.WORK_ORDER_AUTO_ASSIGN;
      aiAnswers('{"skills":["faucet-leak"],"scope":"MINOR","confidence":90,"summary":"Dripping faucet"}');
      const { service, row } = harness({
        grants,
        at: workOrder,
        day: [
          { technicianId: 'tech-kevin', at: { latitude: 30.1, longitude: -95.5 } },
          { technicianId: 'tech-kevin', at: { latitude: 30.1, longitude: -95.5 } },
          { technicianId: 'tech-amy', at: { latitude: 30.2, longitude: -95.6 } },
        ],
      });

      await service.triage(machine, VISIT, handoff());

      expect(row()).toMatchObject({
        technicianId: 'tech-amy',
        reason: 'Would assign Amy: Faucet Leak; minor job; no job within 10 miles that day, fewest visits.',
      });
    });
  });

  it('picks only from the work-order crew once the office has chosen one', async () => {
    aiAnswers('{"skills":["faucet-leak"],"scope":"MINOR","confidence":90,"summary":"Dripping faucet"}');
    const { service, admin, row } = harness({
      crew: ['tech-amy'],
      grants: [
        { technicianId: 'tech-kevin', skillId: 'skill-faucet', level: 'FULL', note: null },
        { technicianId: 'tech-amy', skillId: 'skill-faucet', level: 'LIMITED', note: 'MINOR REPAIRS ONLY' },
      ],
    });
    await service.triage(machine, VISIT, handoff());
    expect(admin.autoAssignWorkOrder).toHaveBeenCalledWith(machine, VISIT, 'tech-amy', expect.anything(), { quiet: false });
    expect(row()).toMatchObject({ technicianId: 'tech-amy' });
  });

  it('reads a re-send with the same text once', async () => {
    const fetchMock = aiAnswers('{"skills":["faucet-leak"],"scope":"MINOR","confidence":90,"summary":"x"}');
    const { service, admin } = harness();
    admin.autoAssignWorkOrder.mockResolvedValue(false);
    await service.triage(machine, VISIT, handoff());
    await service.triage(machine, VISIT, handoff());
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('reads again when the work order text changes', async () => {
    const fetchMock = aiAnswers(
      '{"skills":["faucet-leak"],"scope":"MINOR","confidence":90,"summary":"x"}',
      '{"skills":["water-heater"],"scope":"MAJOR","confidence":90,"summary":"y"}',
    );
    const { service, admin } = harness();
    admin.autoAssignWorkOrder.mockResolvedValue(false);
    await service.triage(machine, VISIT, handoff());
    await service.triage(machine, VISIT, handoff('No hot water, heater tank leaking'));
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('does not read a visit that already has a technician', async () => {
    const fetchMock = aiAnswers();
    const { service, row } = harness({ assigned: true });
    await service.triage(machine, VISIT, handoff());
    expect(fetchMock).not.toHaveBeenCalled();
    expect(row()).toBeNull();
  });

  it('leaves a vague work order for the office', async () => {
    aiAnswers('{"skills":["faucet-leak"],"scope":"MINOR","confidence":40,"summary":"?"}');
    const { service, admin, row } = harness();
    await service.triage(machine, VISIT, handoff('fix it'));
    expect(admin.autoAssignWorkOrder).not.toHaveBeenCalled();
    expect(row()).toMatchObject({ outcome: WorkOrderTriageOutcome.LOW_CONFIDENCE });
  });

  it('leaves it unassigned when nobody fits', async () => {
    aiAnswers('{"skills":["water-heater"],"scope":"MAJOR","confidence":90,"summary":"Replace heater"}');
    const { service, admin, row } = harness({
      grants: [{ technicianId: 'tech-kevin', skillId: 'skill-heater', level: 'LIMITED', note: 'MINOR REPAIRS ONLY' }],
    });
    await service.triage(machine, VISIT, handoff('Replace the water heater'));
    expect(admin.autoAssignWorkOrder).not.toHaveBeenCalled();
    expect(row()).toMatchObject({ outcome: WorkOrderTriageOutcome.NO_FIT, technicianId: null });
  });

  it('records a failed reading instead of throwing', async () => {
    global.fetch = jest.fn(async () => ({ ok: false, status: 500, json: async () => ({}) })) as never;
    const { service, admin, row } = harness();
    await service.triage(machine, VISIT, handoff());
    expect(admin.autoAssignWorkOrder).not.toHaveBeenCalled();
    expect(row()).toMatchObject({ outcome: WorkOrderTriageOutcome.AI_FAILED });
  });

  it('stops reading at the daily ceiling', async () => {
    const previous = process.env.WORK_ORDER_TRIAGE_DAILY_CEILING;
    process.env.WORK_ORDER_TRIAGE_DAILY_CEILING = '1';
    try {
      const fetchMock = aiAnswers('{"skills":["faucet-leak"],"scope":"MINOR","confidence":90,"summary":"x"}');
      const { service, row } = harness();
      await service.triage(machine, VISIT, handoff('first'));
      await service.triage(machine, VISIT, handoff('second, different text'));
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(row()).toMatchObject({ outcome: WorkOrderTriageOutcome.DAILY_LIMIT });
    } finally {
      if (previous === undefined) delete process.env.WORK_ORDER_TRIAGE_DAILY_CEILING;
      else process.env.WORK_ORDER_TRIAGE_DAILY_CEILING = previous;
    }
  });
});
