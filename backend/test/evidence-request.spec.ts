import 'reflect-metadata';

import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import { UserRole } from '@texasrenters/shared';

import { CreateEvidenceRequestDto, MAX_EVIDENCE_REQUEST_AREAS } from '../src/admin/admin.dto';
import { AdminService } from '../src/admin/admin.service';
import type { AuthenticatedUser } from '../src/common/auth';
import { PresenceService } from '../src/realtime/presence.service';

const AREA = '20000000-0000-4000-8000-000000000001';
const ITEM = '20000000-0000-4000-8000-000000000002';
const OTHER_AREA = '20000000-0000-4000-8000-000000000005';
const FOREIGN_AREA = '20000000-0000-4000-8000-000000000006';
const ORG = '20000000-0000-4000-8000-000000000003';
const JOB = '20000000-0000-4000-8000-000000000004';

const reviewer: AuthenticatedUser = {
  id: '20000000-0000-4000-8000-000000000005',
  authUserId: 'auth-reviewer',
  organizationId: ORG,
  displayName: 'Ada Lane',
  roles: [UserRole.PROPERTY_ADMIN],
  permissions: ['inspections:manage'],
  mustChangePassword: false,
  principalType: 'USER',
};

/** The service over a job in `status`, with two technicians on it. */
function harness(status: string) {
  const tx = {
    areaEvidenceRequest: {
      create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => ({ id: 'request-1', ...data })),
    },
    inspection: { updateMany: jest.fn(), update: jest.fn() },
    auditLog: { create: jest.fn().mockResolvedValue({}) },
  };
  const prisma = {
    inspection: {
      findFirst: jest.fn().mockResolvedValue({ id: JOB, status }),
      updateMany: jest.fn(),
      update: jest.fn(),
    },
    inspectionArea: {
      // Only the areas that are this inspection's come back, as the query asks.
      findMany: jest.fn(async ({ where }: { where: { id: { in: string[] } } }) =>
        [AREA, OTHER_AREA]
          .filter((id) => where.id.in.includes(id))
          .map((id) => ({ id, propertyAreaId: `catalog-${id}` })),
      ),
    },
    areaChecklistItem: { count: jest.fn().mockResolvedValue(1) },
    inspectionAssignment: {
      findMany: jest.fn().mockResolvedValue([{ technicianId: 'tech-1' }, { technicianId: 'tech-2' }]),
    },
    $transaction: jest.fn(async (run: (client: typeof tx) => unknown) => run(tx)),
  };
  const events = { publish: jest.fn() };
  const service = new AdminService(prisma as never, new PresenceService(), events as never);
  return { tx, prisma, events, service };
}

/**
 * Asking for more evidence never sends the job back (the office, 2026-12-12:
 * ask "even if the ... inspection is completed").
 *
 * It used to reopen the inspection in the same transaction, which marks the
 * Jobber visit incomplete and restarts the technician's paid time -- the
 * reason the console stopped offering it on 2026-10-05. The request reaches
 * the technician's phone on its own now, so the job stays where it stands.
 */
describe('asking for more evidence', () => {
  const ask = (service: AdminService) =>
    service.createEvidenceRequest(reviewer, JOB, {
      inspectionAreaId: AREA,
      checklistItemIds: [ITEM],
      note: '  Need a close-up of the water stain above the window.  ',
    });

  it.each(['COMPLETED', 'TECHNICIAN_SUBMITTED', 'REVIEW_REQUIRED', 'UNDER_REVIEW', 'IN_PROGRESS', 'SCHEDULED'])(
    'leaves a %s inspection in the state it was asked in',
    async (status) => {
      const { tx, prisma, service } = harness(status);

      await ask(service);

      for (const client of [tx.inspection, prisma.inspection]) {
        expect(client.updateMany).not.toHaveBeenCalled();
        expect(client.update).not.toHaveBeenCalled();
      }
      expect(tx.areaEvidenceRequest.create.mock.calls[0]![0].data).toMatchObject({
        organizationId: ORG,
        inspectionId: JOB,
        inspectionAreaId: AREA,
        checklistItemIds: [ITEM],
        note: 'Need a close-up of the water stain above the window.',
        requestedById: reviewer.id,
      });
    },
  );

  it('goes on the job’s history, saying the job was not reopened', async () => {
    const { tx, service } = harness('COMPLETED');

    await ask(service);

    expect(tx.auditLog.create.mock.calls[0]![0].data).toMatchObject({
      organizationId: ORG,
      actorUserId: reviewer.id,
      action: 'INSPECTION_EVIDENCE_REQUESTED',
      entityId: JOB,
      metadata: { requestId: 'request-1', inspectionAreaId: AREA, inspectionStatus: 'COMPLETED', reopened: false },
    });
  });

  it('tells everybody on the job, once it is written', async () => {
    const { events, service } = harness('COMPLETED');

    await ask(service);

    expect(events.publish.mock.calls).toEqual([
      ['tech-1', JOB, 'EVIDENCE_REQUESTED'],
      ['tech-2', JOB, 'EVIDENCE_REQUESTED'],
    ]);
  });

  it('refuses a cancelled inspection, and one whose area or items are not its own', async () => {
    const cancelled = harness('CANCELLED');
    await expect(ask(cancelled.service)).rejects.toMatchObject({ code: 'INSPECTION_CANCELLED' });

    const elsewhere = harness('COMPLETED');
    elsewhere.prisma.inspectionArea.findMany.mockResolvedValue([]);
    await expect(ask(elsewhere.service)).rejects.toMatchObject({ code: 'INSPECTION_AREA_NOT_FOUND' });

    const foreign = harness('COMPLETED');
    foreign.prisma.areaChecklistItem.count.mockResolvedValue(0);
    await expect(ask(foreign.service)).rejects.toMatchObject({ code: 'CHECKLIST_ITEM_NOT_IN_AREA' });
    for (const { tx, events } of [cancelled, elsewhere, foreign]) {
      expect(tx.areaEvidenceRequest.create).not.toHaveBeenCalled();
      expect(events.publish).not.toHaveBeenCalled();
    }
  });
});

/**
 * Several areas in one send (the office, 2026-12-12, of the one-area picker:
 * "this should be checkbox so we can request as many as we need").
 */
describe('asking for more evidence in several areas at once', () => {
  const askMany = (service: AdminService, extra: Record<string, unknown> = {}) =>
    service.createEvidenceRequest(reviewer, JOB, {
      // Named twice, as a double click would.
      inspectionAreaIds: [AREA, OTHER_AREA, AREA],
      note: 'Wide shot of each wall.',
      ...extra,
    });

  it('writes one request and one history line per area, together, with the same words', async () => {
    const { tx, prisma, service } = harness('COMPLETED');

    const made = await askMany(service);

    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(tx.areaEvidenceRequest.create.mock.calls.map(([call]) => call.data)).toEqual(
      [AREA, OTHER_AREA].map((inspectionAreaId) => ({
        organizationId: ORG,
        inspectionId: JOB,
        inspectionAreaId,
        checklistItemIds: [],
        note: 'Wide shot of each wall.',
        requestedById: reviewer.id,
      })),
    );
    expect(tx.auditLog.create.mock.calls.map(([call]) => call.data.metadata.inspectionAreaId)).toEqual([
      AREA,
      OTHER_AREA,
    ]);
    expect(made).toHaveLength(2);
  });

  it('notifies each technician once, not once per area', async () => {
    const { events, service } = harness('COMPLETED');

    await askMany(service);

    expect(events.publish.mock.calls).toEqual([
      ['tech-1', JOB, 'EVIDENCE_REQUESTED'],
      ['tech-2', JOB, 'EVIDENCE_REQUESTED'],
    ]);
  });

  it('writes nothing when one of the areas is another inspection’s', async () => {
    const { tx, events, service } = harness('COMPLETED');

    await expect(
      askMany(service, { inspectionAreaIds: [AREA, FOREIGN_AREA] }),
    ).rejects.toMatchObject({ code: 'INSPECTION_AREA_NOT_FOUND' });
    expect(tx.areaEvidenceRequest.create).not.toHaveBeenCalled();
    expect(events.publish).not.toHaveBeenCalled();
  });

  it('refuses checklist items over more than one area, since items are one area’s own', async () => {
    const { tx, service } = harness('COMPLETED');

    await expect(askMany(service, { checklistItemIds: [ITEM] })).rejects.toMatchObject({
      code: 'CHECKLIST_ITEMS_NEED_ONE_AREA',
    });
    expect(tx.areaEvidenceRequest.create).not.toHaveBeenCalled();
  });
});

describe('evidence request payload', () => {
  it('accepts an area, specific items and a note', async () => {
    const dto = plainToInstance(CreateEvidenceRequestDto, {
      inspectionAreaId: AREA,
      checklistItemIds: [ITEM],
      note: 'Need a close-up of the water stain above the window.',
    });
    expect(await validate(dto)).toHaveLength(0);
  });

  it('accepts a whole-area request with no items', async () => {
    // Empty means "the whole area" rather than "nothing", which is how a
    // reviewer asks for a re-walk rather than one detail.
    const dto = plainToInstance(CreateEvidenceRequestDto, {
      inspectionAreaId: AREA,
      note: 'The walkthrough skipped the far wall.',
    });
    expect(await validate(dto)).toHaveLength(0);
  });

  it('accepts several areas, and refuses none, too many, or a malformed one', async () => {
    const dto = (inspectionAreaIds: unknown) =>
      validate(plainToInstance(CreateEvidenceRequestDto, { inspectionAreaIds, note: 'Wide shot of each wall.' }));

    expect(await dto([AREA, OTHER_AREA])).toHaveLength(0);
    expect(await dto([])).not.toHaveLength(0);
    expect(await dto(Array.from({ length: MAX_EVIDENCE_REQUEST_AREAS + 1 }, () => AREA))).not.toHaveLength(0);
    expect(await dto([AREA, 'not-a-uuid'])).not.toHaveLength(0);
    // Neither form named.
    expect(await validate(plainToInstance(CreateEvidenceRequestDto, { note: 'Wide shot.' }))).not.toHaveLength(0);
  });

  it('requires a note', async () => {
    // A request that does not say what is wrong sends the technician back to a
    // finished room with nothing to act on — the exact failure this replaces.
    const dto = plainToInstance(CreateEvidenceRequestDto, { inspectionAreaId: AREA });
    const errors = await validate(dto);
    expect(errors.map((error) => error.property)).toContain('note');
  });

  it('rejects an empty or whitespace note', async () => {
    const dto = plainToInstance(CreateEvidenceRequestDto, {
      inspectionAreaId: AREA,
      note: '  ',
    });
    expect(await validate(dto)).not.toHaveLength(0);
  });

  it('rejects a malformed area id rather than querying on it', async () => {
    const dto = plainToInstance(CreateEvidenceRequestDto, {
      inspectionAreaId: 'not-a-uuid',
      note: 'Please re-check the ceiling.',
    });
    const errors = await validate(dto);
    expect(errors.map((error) => error.property)).toContain('inspectionAreaId');
  });

  it('rejects a malformed checklist item id', async () => {
    const dto = plainToInstance(CreateEvidenceRequestDto, {
      inspectionAreaId: AREA,
      checklistItemIds: [ITEM, 'nope'],
      note: 'Please re-check the ceiling.',
    });
    const errors = await validate(dto);
    expect(errors.map((error) => error.property)).toContain('checklistItemIds');
  });

  it('bounds the item list', async () => {
    const dto = plainToInstance(CreateEvidenceRequestDto, {
      inspectionAreaId: AREA,
      checklistItemIds: Array.from({ length: 51 }, () => ITEM),
      note: 'Please re-check everything.',
    });
    const errors = await validate(dto);
    expect(errors.map((error) => error.property)).toContain('checklistItemIds');
  });
});
