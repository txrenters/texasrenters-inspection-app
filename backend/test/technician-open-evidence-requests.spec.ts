import 'reflect-metadata';

import { UserRole } from '@texasrenters/shared';

import type { AuthenticatedUser } from '../src/common/auth';
import { TechnicianService } from '../src/technician/technician.service';

const technician: AuthenticatedUser = {
  id: '10000000-0000-4000-8000-000000000004',
  authUserId: 'auth-technician',
  organizationId: '10000000-0000-4000-8000-000000000001',
  displayName: 'Field Technician',
  roles: [UserRole.INSPECTION_TECHNICIAN],
  permissions: [],
  mustChangePassword: false,
  // Added with `principalType`; these fixtures are people, not integrations.
  principalType: 'USER',
};

function build(rows: unknown[] = []) {
  const findMany = jest.fn().mockResolvedValue(rows);
  const service = new TechnicianService(
    { areaEvidenceRequest: { findMany } } as never,
    {} as never,
    {} as never,
    {} as never,
  );
  return { findMany, service };
}

/** A row shaped like the select in `openEvidenceRequests`. */
function request(overrides: Record<string, unknown> = {}) {
  return {
    id: 'request-1',
    inspectionId: 'inspection-1',
    inspectionAreaId: 'area-1',
    note: 'The dishwasher was never opened.',
    requestedAt: new Date('2026-08-12T09:00:00.000Z'),
    inspectionArea: { propertyArea: { name: 'Kitchen' } },
    inspection: {
      propertywareBuilding: { name: '17351 Wireframe Dr' },
      propertywareUnit: { name: 'Unit B' },
    },
    ...overrides,
  };
}

describe('open evidence requests', () => {
  it('asks only for this technician’s current assignments', async () => {
    const { findMany, service } = build();

    await service.openEvidenceRequests(technician);

    const where = findMany.mock.calls[0][0].where;
    // `isCurrent` is the load-bearing part: without it a reassigned inspection
    // keeps notifying the technician who no longer has it, and they drive to a
    // property that is not theirs.
    expect(where.inspection.assignments.some).toEqual({
      technicianId: technician.id,
      isCurrent: true,
    });
  });

  it('lists a request on a job already submitted or completed, and never one on a cancelled job', async () => {
    const { findMany, service } = build();

    await service.openEvidenceRequests(technician);

    const where = findMany.mock.calls[0][0].where;
    expect(where.status).toBe('OPEN');
    // Asking no longer sends the job back (2026-12-12), so the job a request
    // is about is usually done, and this list is the only place it is met.
    // It used to leave completed jobs out. A cancelled job is nobody's to visit.
    expect(where.inspection.status).toEqual({ not: 'CANCELLED' });
  });

  it('answers oldest first', async () => {
    const { findMany, service } = build();

    await service.openEvidenceRequests(technician);

    // The one that has been waiting longest is the one to do.
    expect(findMany.mock.calls[0][0].orderBy).toEqual({ requestedAt: 'asc' });
  });

  it('names the property, because this is read outside any one inspection', async () => {
    const { service } = build([request()]);

    const [first] = await service.openEvidenceRequests(technician);

    // An area name alone does not tell a technician which building to drive to.
    expect(first).toMatchObject({
      roomName: 'Kitchen',
      propertyName: '17351 Wireframe Dr',
      unitName: 'Unit B',
      inspectionId: 'inspection-1',
      roomId: 'area-1',
    });
    expect(first!.requestedAt).toBe('2026-08-12T09:00:00.000Z');
  });

  it('survives a property or unit the join did not resolve', async () => {
    const { service } = build([
      request({ inspection: { propertywareBuilding: null, propertywareUnit: null } }),
    ]);

    const [first] = await service.openEvidenceRequests(technician);

    // A missing name must not blank the row: the request still has to be
    // actionable, and the area name is the part that locates the work.
    expect(first).toMatchObject({ propertyName: 'Property', unitName: null });
  });
});

describe('marking a request captured', () => {
  function harness(found: { id: string; inspectionId: string } | null) {
    const prisma = {
      areaEvidenceRequest: {
        findFirst: jest.fn().mockResolvedValue(found),
        update: jest.fn().mockResolvedValue({}),
      },
      auditLog: { create: jest.fn().mockResolvedValue({}) },
      inspection: { update: jest.fn(), updateMany: jest.fn() },
    };
    const service = new TechnicianService(prisma as never, {} as never, {} as never, {} as never);
    return { prisma, service };
  }

  it('closes only their own open request, puts it on the job’s history, and leaves the job as it stands', async () => {
    const { prisma, service } = harness({ id: 'request-1', inspectionId: 'job-1' });

    await expect(service.resolveEvidenceRequest(technician, 'request-1')).resolves.toEqual({
      id: 'request-1',
      status: 'RESOLVED',
    });

    expect(prisma.areaEvidenceRequest.findFirst.mock.calls[0][0].where).toMatchObject({
      id: 'request-1',
      status: 'OPEN',
      inspection: {
        organizationId: technician.organizationId,
        assignments: { some: { technicianId: technician.id, isCurrent: true } },
      },
    });
    expect(prisma.areaEvidenceRequest.update.mock.calls[0][0].data).toMatchObject({
      status: 'RESOLVED',
      resolvedById: technician.id,
    });
    expect(prisma.auditLog.create.mock.calls[0][0].data).toMatchObject({
      organizationId: technician.organizationId,
      actorUserId: technician.id,
      action: 'INSPECTION_EVIDENCE_REQUEST_RESOLVED',
      entityType: 'Inspection',
      entityId: 'job-1',
      metadata: { requestId: 'request-1' },
    });
    // A job already submitted stays submitted: answering a request is not a resubmission.
    expect(prisma.inspection.update).not.toHaveBeenCalled();
    expect(prisma.inspection.updateMany).not.toHaveBeenCalled();
  });

  it('refuses a request that is not theirs, or no longer open', async () => {
    const { prisma, service } = harness(null);

    await expect(service.resolveEvidenceRequest(technician, 'request-1')).rejects.toMatchObject({
      code: 'EVIDENCE_REQUEST_NOT_FOUND',
    });
    expect(prisma.areaEvidenceRequest.update).not.toHaveBeenCalled();
    expect(prisma.auditLog.create).not.toHaveBeenCalled();
  });
});
