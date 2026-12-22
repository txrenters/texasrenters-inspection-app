import { UserRole } from '@texasrenters/shared';

import { AdminService } from '../src/admin/admin.service';
import { inspectionSearchWhere, inspectionStatusWhere } from '../src/admin/inspection-list-where';
import type { AuthenticatedUser } from '../src/common/auth';
import { searchTerms } from '../src/common/search-terms';
import { PresenceService } from '../src/realtime/presence.service';

/**
 * The inspections list's search, day and status (the office, 2026-10-07: "if I
 * search for a property or a schedule or the technician it will not show
 * sometimes").
 */

const user: AuthenticatedUser = {
  id: '10000000-0000-4000-8000-000000000002',
  authUserId: 'auth-admin',
  organizationId: '10000000-0000-4000-8000-000000000001',
  displayName: 'Office',
  roles: [UserRole.PROPERTY_ADMIN],
  permissions: ['inspections:read'],
  mustChangePassword: false,
  principalType: 'USER',
};

function listing() {
  const prisma = {
    inspection: {
      findMany: jest.fn().mockResolvedValue([]),
      count: jest.fn().mockResolvedValue(0),
      findFirst: jest.fn().mockResolvedValue(null),
      groupBy: jest.fn().mockResolvedValue([]),
    },
    inspectionPhoto: { groupBy: jest.fn().mockResolvedValue([]) },
    propertywareTenant: { findMany: jest.fn().mockResolvedValue([]) },
    jobberPropertyLink: { findMany: jest.fn().mockResolvedValue([]) },
    jobberRecord: { findMany: jest.fn().mockResolvedValue([]) },
    $queryRaw: jest.fn().mockResolvedValue([]),
  };
  const service = new AdminService(prisma as never, new PresenceService());
  const rows = async (query: Record<string, unknown>) =>
    (await service.inspections(user, { page: 1, pageSize: 20, ...query } as never)).items as unknown as Array<{
      id: string;
      jobberClientId: string | null;
      jobberJobNumber: string | null;
    }>;
  const list = async (query: Record<string, unknown>) => {
    await service.inspections(user, { page: 1, pageSize: 20, ...query } as never);
    return prisma.inspection.findMany.mock.calls.at(-1)![0] as {
      where: { AND?: unknown[] } & Record<string, unknown>;
      select: Record<string, unknown>;
    };
  };
  return { list, prisma, rows };
}

describe('what was typed, as words', () => {
  it('finds every word, in any order, whatever the punctuation', () => {
    expect(searchTerms('  Flower Gate, 5819  ')).toEqual([['flower'], ['gate'], ['5819']]);
  });

  it('finds a street word in either spelling', () => {
    expect(searchTerms('Rolling Stream Dr')).toEqual([['rolling'], ['stream'], ['drive', 'dr']]);
    expect(searchTerms('Lane')).toEqual([['lane', 'ln']]);
  });

  it('leaves out the words nobody’s data holds, and repeats', () => {
    expect(searchTerms('Unit B apt b')).toEqual([['b']]);
    expect(searchTerms('')).toEqual([]);
    expect(searchTerms(undefined)).toEqual([]);
  });
});

describe('the search', () => {
  it('looks for each word in the property, the unit, the visit title and the technician', () => {
    const [clause] = inspectionSearchWhere('Amy');
    const text = JSON.stringify(clause);

    expect(text).toContain('"assignments":{"some":{"isCurrent":true,"technician":{"displayName":{"contains":"amy"');
    expect(text).toContain('"jobberVisitTitle":{"contains":"amy"');
    expect(text).toContain('"propertywareUnit":{"name":{"contains":"amy"');
    expect(text).toContain('"city":{"contains":"amy"');
    // A property the inspection was created against, without Propertyware.
    expect(text).toContain('"property":{"name":{"contains":"amy"');
  });

  it('needs every word found, one clause each, and either spelling of a street word', () => {
    const clauses = inspectionSearchWhere('Rolling Stream Dr');

    expect(clauses).toHaveLength(3);
    expect(JSON.stringify(clauses[2])).toContain('"contains":"drive"');
    expect(JSON.stringify(clauses[2])).toContain('"contains":"dr"');
  });

  it('reaches the technician from the list, and never overwrites another filter', async () => {
    const { list } = listing();

    const query = await list({ search: 'Amy Wilson', status: 'DONE', unassignedOnly: 'false' });

    // Two words, and the status's own OR, all side by side.
    expect(query.where.AND).toHaveLength(3);
    expect(JSON.stringify(query.where.AND)).toContain('"displayName":{"contains":"wilson"');
    expect(query.where.OR).toBeUndefined();
  });
});

describe('unassigned', () => {
  // The office, 2026-12-22: "when i click unscheduled later, it should not take off the assign technician".
  it('takes in the visits scheduled later, whoever is on them, only for the Schedule’s panel that asks', async () => {
    const { list, prisma } = listing();
    const visitExtras = { findMany: jest.fn().mockResolvedValue([{ inspectionId: 'later-1' }]) };
    (prisma as Record<string, unknown>).visitExtras = visitExtras;

    const panel = await list({ unassignedOnly: 'true', withScheduledLater: 'true' });
    expect(panel.where.AND).toContainEqual({ OR: [{ assignments: { none: { isCurrent: true } } }, { id: { in: ['later-1'] } }] });
    expect(visitExtras.findMany.mock.calls[0][0].where).toMatchObject({ scheduleLater: true });

    // Every other reader of "unassigned" -- the dashboard, the sidebar -- is as it was, and asks nothing more.
    const plain = await list({ unassignedOnly: 'true' });
    expect(plain.where.AND).toContainEqual({ assignments: { none: { isCurrent: true } } });
    expect(visitExtras.findMany).toHaveBeenCalledTimes(1);
  });

  it('is a visit still to come with nobody on it, as the dashboard counts it', async () => {
    const { list } = listing();

    const query = await list({ unassignedOnly: 'true' });
    const upcoming = (query.where.AND as Array<{ status?: { in: string[] } }>).find((clause) => clause.status)!;

    expect(query.where.AND).toContainEqual({ assignments: { none: { isCurrent: true } } });
    expect(upcoming.status!.in).toEqual(
      expect.arrayContaining(['SCHEDULED', 'IN_PROGRESS', 'FOLLOW_UP_REQUIRED']),
    );
    for (const finished of ['CANCELLED', 'COMPLETED', 'TECHNICIAN_SUBMITTED', 'REVIEW_REQUIRED'])
      expect(upcoming.status!.in).not.toContain(finished);
  });

  // The office, 2026-12-09: work order 44763 was "COMPLETED - VERIFIED - WAITING ON BILL" and still listed.
  it('leaves out a work order that is already done, in the maintenance app or in Jobber', async () => {
    const { list, prisma } = listing();
    prisma.$queryRaw.mockResolvedValue([{ id: 'wo-done-1' }, { id: 'wo-done-2' }]);

    const query = await list({ unassignedOnly: 'true' });

    expect(query.where.AND).toContainEqual({ id: { notIn: ['wo-done-1', 'wo-done-2'] } });
    // The count is the same query's, so the button's number leaves them out too.
    expect(prisma.inspection.count.mock.calls.at(-1)![0].where).toEqual(query.where);
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
  });

  it('asks which are done for no other list, and filters nothing when none are', async () => {
    const { list, prisma } = listing();

    const every = await list({});
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
    expect(JSON.stringify(every.where)).not.toContain('notIn');

    const unassigned = await list({ unassignedOnly: 'true' });
    expect(JSON.stringify(unassigned.where)).not.toContain('notIn');
  });
});

describe('the Jobber client of an unassigned visit (2026-12-08)', () => {
  const visit = (id: string, buildingId: string, unitId: string | null = null) => ({
    id,
    status: 'SCHEDULED',
    inspectionType: 'MAINTENANCE',
    scheduledAt: new Date('2026-12-14T00:00:00.000Z'),
    propertywareBuilding: { id: buildingId },
    propertywareUnit: unitId ? { id: unitId } : null,
    propertywareLease: null,
    _count: { areas: 0, findings: 0 },
  });
  const link = (buildingId: string, jobberClientId: string, unitId: string | null = null) => ({
    propertywareBuildingId: buildingId,
    propertywareUnitId: unitId,
    jobberClientId,
  });

  it('is the client its property is linked to, read once for the page and never from Jobber', async () => {
    const { prisma, rows } = listing();
    prisma.inspection.findMany.mockResolvedValue([visit('a', 'b-1'), visit('b', 'b-2'), visit('c', 'b-3')]);
    prisma.jobberPropertyLink.findMany.mockResolvedValue([link('b-1', 'client-1'), link('b-2', 'client-2')]);

    const items = await rows({ unassignedOnly: 'true' });

    expect(items.map((item) => item.jobberClientId)).toEqual(['client-1', 'client-2', null]);
    expect(prisma.jobberPropertyLink.findMany).toHaveBeenCalledTimes(1);
    expect(prisma.jobberPropertyLink.findMany.mock.calls[0][0].where).toMatchObject({
      organizationId: user.organizationId,
      status: 'LINKED',
      propertywareBuildingId: { in: ['b-1', 'b-2', 'b-3'] },
    });
  });

  it('is the unit’s own client, and nobody’s where a building’s links name two', async () => {
    const { prisma, rows } = listing();
    prisma.inspection.findMany.mockResolvedValue([visit('a', 'b-1', 'u-2'), visit('b', 'b-1')]);
    prisma.jobberPropertyLink.findMany.mockResolvedValue([link('b-1', 'client-1', 'u-1'), link('b-1', 'client-2', 'u-2')]);

    const items = await rows({ unassignedOnly: 'true' });

    expect(items.map((item) => item.jobberClientId)).toEqual(['client-2', null]);
  });

  it('takes the number and the client of a work order’s Jobber job from this app’s copy of it', async () => {
    const { prisma, rows } = listing();
    prisma.inspection.findMany.mockResolvedValue([
      // A work order: its job, and no number yet -- no visit has been seen to copy it from.
      { ...visit('a', 'b-1'), jobberJobId: 'job-1', jobberJobNumber: null },
      // The sync's own number is kept, whatever the copy says.
      { ...visit('b', 'b-2'), jobberJobId: 'job-2', jobberJobNumber: '500' },
      // A job made since the copy was last read: no number, and the property's client.
      { ...visit('c', 'b-1'), jobberJobId: 'job-new', jobberJobNumber: null },
    ]);
    prisma.jobberPropertyLink.findMany.mockResolvedValue([link('b-1', 'client-of-link')]);
    prisma.jobberRecord.findMany.mockResolvedValue([
      { jobberId: 'job-1', number: '21071', clientJobberId: 'client-of-job' },
      { jobberId: 'job-2', number: '999', clientJobberId: null },
    ]);

    const items = await rows({ unassignedOnly: 'true' });

    expect(items.map((item) => item.jobberJobNumber)).toEqual(['21071', '500', null]);
    expect(items.map((item) => item.jobberClientId)).toEqual(['client-of-job', null, 'client-of-link']);
    expect(prisma.jobberRecord.findMany).toHaveBeenCalledTimes(1);
    expect(prisma.jobberRecord.findMany.mock.calls[0][0].where).toEqual({
      organizationId: user.organizationId,
      kind: 'JOB',
      jobberId: { in: ['job-1', 'job-2', 'job-new'] },
    });
  });

  it('is not read for any other list', async () => {
    const { prisma, rows } = listing();
    prisma.inspection.findMany.mockResolvedValue([visit('a', 'b-1')]);

    const items = await rows({});

    expect(prisma.jobberPropertyLink.findMany).not.toHaveBeenCalled();
    expect(prisma.jobberRecord.findMany).not.toHaveBeenCalled();
    expect(items[0].jobberClientId).toBeNull();
  });
});

describe('one day', () => {
  it('is the visits scheduled on it, held as that day’s UTC midnight', async () => {
    const { list } = listing();

    const query = await list({ scheduledOn: '2026-12-14' });

    expect(query.where.AND).toContainEqual({ scheduledAt: new Date('2026-12-14T00:00:00.000Z') });
  });
});

describe('the status filter, in the office’s words', () => {
  it('reads Done as every submitted visit the technician got into', () => {
    const done = inspectionStatusWhere('DONE') as { status: { in: string[] }; OR: unknown[] };

    expect(done.status.in).toEqual(
      expect.arrayContaining(['TECHNICIAN_SUBMITTED', 'PROCESSING', 'REVIEW_REQUIRED', 'COMPLETED']),
    );
    expect(done.status.in).not.toContain('CANCELLED');
    // A null reason is done too: NOT startsWith alone would drop it in SQL.
    expect(done.OR).toContainEqual({ completionBlockedReason: null });
  });

  it('reads Could not get in from the technician’s reason', () => {
    expect(inspectionStatusWhere('COULD_NOT_GET_IN')).toMatchObject({
      completionBlockedReason: { startsWith: 'Could not get in' },
    });
  });

  it('still honours a raw status from a link written before', () => {
    expect(inspectionStatusWhere('REVIEW_REQUIRED')).toEqual({ status: 'REVIEW_REQUIRED' });
    expect(inspectionStatusWhere('FOLLOW_UP')).toEqual({ status: 'FOLLOW_UP_REQUIRED' });
  });

  it('hands each row what it needs to say it the same way', async () => {
    const { list } = listing();

    const query = await list({});

    expect(query.select.completionBlockedReason).toBe(true);
  });
});

describe('the type tabs (console-development)', () => {
  it('counts every type under the same filters, but not the type itself', async () => {
    const { prisma } = listing();
    prisma.inspection.groupBy.mockResolvedValue([
      { inspectionType: 'OCCUPIED', _count: { _all: 6 } },
      { inspectionType: 'HVAC', _count: { _all: 3 } },
    ]);
    const service = new AdminService(prisma as never, new PresenceService());

    const page = (await service.inspections(user, {
      page: 1,
      pageSize: 20,
      inspectionType: 'HVAC',
      scheduledOn: '2026-10-09',
      withTypeCounts: 'true',
    } as never)) as { typeCounts?: Record<string, number> };

    expect(page.typeCounts).toEqual({ OCCUPIED: 6, HVAC: 3 });
    const counted = prisma.inspection.groupBy.mock.calls[0][0] as { where: Record<string, unknown> };
    // The day still narrows the counts; the open tab does not.
    expect(counted.where.inspectionType).toBeUndefined();
    expect(JSON.stringify(counted.where)).toContain('2026-10-09');
    const listed = prisma.inspection.findMany.mock.calls[0][0] as { where: Record<string, unknown> };
    expect(listed.where.inspectionType).toBe('HVAC');
  });

  it('costs other callers nothing: no grouped count unless asked', async () => {
    const { list, prisma } = listing();

    await list({ scheduledOn: '2026-10-09' });

    expect(prisma.inspection.groupBy).not.toHaveBeenCalled();
  });
});

describe('the work orders handed over by the maintenance app', () => {
  it('are the visits whose source is the work order, and each row carries its number', async () => {
    const { list } = listing();

    const { where, select } = await list({ source: 'WORK_ORDER' });

    expect(where.source).toBe('WORK_ORDER');
    expect(select.workOrderNumber).toBe(true);
  });

  it('are not singled out unless asked', async () => {
    const { list } = listing();

    const { where } = await list({});

    expect(where.source).toBeUndefined();
  });
});
