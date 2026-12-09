import { unscheduledVisits, type StoredVisitCopy } from '../src/integrations/jobber/jobber-unscheduled';
import { JobberUnscheduledService, UNSCHEDULED_MOST } from '../src/integrations/jobber/jobber-unscheduled.service';

/**
 * Jobber's Unscheduled list, from this app's own copies of Jobber's visits (the
 * office, 2026-12-10, with Jobber's panel: "in jobber the unscheduled is
 * already assigned by technicians, so when select or filter by team the
 * unscheduled card also change"). Everything invented.
 */

const ORG = '10000000-0000-4000-8000-000000000001';
const ADA = { id: 'tech-a', displayName: 'Ada Lane', email: 'ada@example.test' };
const BEN = { id: 'tech-b', displayName: 'Ben Sample', email: 'ben@example.test' };

const payload = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  title: `12 Sample St - General Maintenance - #${id}`,
  instructions: ' Fix the gate ',
  startAt: null,
  completedAt: null,
  createdAt: '2026-12-01T15:00:00Z',
  visitStatus: 'UNSCHEDULED',
  job: { id: `job-${id}`, jobNumber: 21000 },
  client: { id: 'client-1', name: '12 Sample St' },
  property: { id: 'prop-1', address: { street1: '12 Sample St', street2: null, city: 'Testville', province: 'TX', postalCode: '00000' } },
  assignedUsers: { nodes: [{ id: 'u-1', email: { raw: 'Ada@Example.test' }, name: { full: 'Ada L.' } }] },
  ...over,
});
const copy = (id: string, over: Record<string, unknown> = {}, more: Partial<StoredVisitCopy> = {}): StoredVisitCopy => ({
  jobberVisitId: id,
  payload: payload(id, over),
  seenAt: new Date('2026-12-09T12:00:00Z'),
  gone: false,
  ...more,
});
const list = (copies: StoredVisitCopy[], over: Partial<Parameters<typeof unscheduledVisits>[0]> = {}) =>
  unscheduledVisits({
    copies,
    technicians: [ADA, BEN],
    buildingOfProperty: new Map([['prop-1', 'b-1']]),
    archivedJobs: new Set(),
    // Every visit's job is a work order still to come here, unless a test says otherwise.
    workOrders: new Map(copies.map((entry) => [`job-${entry.jobberVisitId}`, { inspectionId: `wo-${entry.jobberVisitId}`, done: false }])),
    ...over,
  });

describe("Jobber's Unscheduled list", () => {
  it('is a visit with no day, with who is on it, its job and its place', () => {
    expect(list([copy('1')])).toEqual([
      {
        jobberVisitId: '1',
        title: '12 Sample St - General Maintenance - #1',
        property: '12 Sample St',
        buildingId: 'b-1',
        // The technician here by Jobber's email, named as this app names them.
        team: ['Ada Lane'],
        technicianIds: ['tech-a'],
        createdAt: '2026-12-01T15:00:00Z',
        inspectionId: 'wo-1',
        jobNumber: '21000',
        jobId: 'job-1',
        clientId: 'client-1',
        details: 'Fix the gate',
        address: '12 Sample St, Testville, TX 00000',
      },
    ]);
  });

  it('leaves out a visit with a day, a completed one, and one gone from Jobber or ruled out', () => {
    const visits = list([
      copy('1'),
      copy('2', { startAt: '2026-12-11T15:00:00Z' }),
      copy('3', { completedAt: '2026-12-02T15:00:00Z' }),
      copy('4', { visitStatus: 'COMPLETED' }),
      copy('5', {}, { gone: true }),
    ]);
    expect(visits.map((visit) => visit.jobberVisitId)).toEqual(['1']);
  });

  it('believes the copy read last, whichever table it is from', () => {
    const older = new Date('2026-12-08T12:00:00Z');
    const newer = new Date('2026-12-09T12:00:00Z');
    const visits = list([
      // Given a day since the mirror walked it: on the calendar now, not here.
      copy('1', {}, { seenAt: older }),
      copy('1', { startAt: '2026-12-11T15:00:00Z' }, { seenAt: newer }),
      // Moved to Unscheduled since it was read on a day.
      copy('2', { startAt: '2026-12-05T15:00:00Z' }, { seenAt: older }),
      copy('2', {}, { seenAt: newer }),
      // Deleted in Jobber, whatever the other copy still says.
      copy('3', {}, { seenAt: newer }),
      copy('3', {}, { seenAt: older, gone: true }),
    ]);
    expect(visits.map((visit) => visit.jobberVisitId)).toEqual(['2']);
  });

  it("finds the technician by name where the copy carries no email, and keeps Jobber's name for anybody else", () => {
    const [visit] = list([
      copy('1', {
        assignedUsers: { nodes: [{ id: 'u-2', name: { full: 'ben sample' } }, { id: 'u-3', name: { full: 'Outside Crew' } }] },
      }),
    ]);
    expect(visit!.team).toEqual(['Ben Sample', 'Outside Crew']);
    expect(visit!.technicianIds).toEqual(['tech-b']);
  });

  it('has nobody on a visit Jobber has nobody on', () => {
    const [visit] = list([copy('1', { assignedUsers: { nodes: [] } })]);
    expect(visit).toMatchObject({ team: [], technicianIds: [] });
  });

  // The office, 2026-12-10: "it fetch the old work order, can we only use the data from the current work order we got in the inspection app".
  it('is only the visits of work orders still to come here: one of any other job is left out', () => {
    const visits = list([copy('1'), copy('old'), copy('nojob', { job: null })], {
      workOrders: new Map([['job-1', { inspectionId: 'wo-1', done: false }]]),
    });
    expect(visits.map((visit) => visit.jobberVisitId)).toEqual(['1']);
  });

  it('leaves out a visit of an archived job, and of a work order that is already done', () => {
    const visits = list([copy('1'), copy('2'), copy('3')], {
      archivedJobs: new Set(['job-1']),
      workOrders: new Map([
        ['job-1', { inspectionId: 'wo-1', done: false }],
        ['job-2', { inspectionId: 'wo-2', done: true }],
        ['job-3', { inspectionId: 'wo-3', done: false }],
      ]),
    });
    expect(visits.map((visit) => [visit.jobberVisitId, visit.inspectionId])).toEqual([['3', 'wo-3']]);
  });

  it('is oldest first, as Jobber opens it', () => {
    const visits = list([
      copy('new', { createdAt: '2026-12-05T15:00:00Z' }),
      copy('undated', { createdAt: null }),
      copy('old', { createdAt: '2026-11-20T15:00:00Z' }),
    ]);
    expect(visits.map((visit) => visit.jobberVisitId)).toEqual(['old', 'new', 'undated']);
  });
});

describe('reading it', () => {
  const NOW = new Date('2026-12-10T12:00:00Z');
  const database = (ids: string[]) => {
    const prisma = {
      $queryRaw: jest.fn().mockResolvedValue(ids.map((id) => ({ id }))),
      jobberVisitImport: {
        findMany: jest.fn().mockResolvedValue([
          { jobberVisitId: '1', payload: payload('1'), status: 'SKIPPED_NOT_SYNCED', lastAttemptAt: NOW, updatedAt: NOW },
        ]),
      },
      jobberRecord: {
        findMany: jest.fn().mockImplementation(({ where }: { where: { kind: string } }) =>
          Promise.resolve(
            where.kind === 'VISIT'
              ? [{ jobberId: '2', payload: payload('2'), lastSeenAt: NOW, deletedInJobberAt: null }]
              : [{ jobberId: 'job-2', status: 'archived' }],
          ),
        ),
      },
      userProfile: { findMany: jest.fn().mockResolvedValue([ADA]) },
      jobberPropertyLink: { findMany: jest.fn().mockResolvedValue([{ jobberPropertyId: 'prop-1', propertywareBuildingId: 'b-1' }]) },
      inspection: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'wo-1',
            jobberJobId: 'job-1',
            workOrderImports: [{ payload: { work_order: { service_status: 'Assigned - Waiting on Scheduling' } } }],
          },
          { id: 'wo-2', jobberJobId: 'job-2', workOrderImports: [] },
        ]),
      },
    };
    return { prisma, service: new JobberUnscheduledService(prisma as never) };
  };

  it("is this app's own tables, kept to the organization, and only the visits of work orders still to come", async () => {
    const { prisma, service } = database(['1', '2']);

    const read = await service.list(ORG, NOW);

    // Visit 2's job is archived.
    expect(read.visits.map((visit) => [visit.jobberVisitId, visit.inspectionId, visit.technicianIds])).toEqual([['1', 'wo-1', ['tech-a']]]);
    expect(read).toMatchObject({ more: false, readAt: NOW.toISOString() });
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
    const sql = prisma.$queryRaw.mock.calls[0][0] as { sql: string; values: unknown[] };
    expect(sql.values).toContain(ORG);
    // Asked only for the jobs of those work orders.
    expect(sql.values).toContainEqual(['job-1', 'job-2']);
    expect(sql.sql).toContain('"JobberVisitImport"');
    expect(sql.sql).toContain('"JobberRecord"');
    for (const table of [prisma.jobberVisitImport, prisma.userProfile, prisma.jobberPropertyLink, prisma.inspection])
      expect(JSON.stringify(table.findMany.mock.calls[0][0].where)).toContain(ORG);
    const asked = prisma.inspection.findMany.mock.calls[0][0].where;
    expect(asked).toMatchObject({ source: 'WORK_ORDER', jobberJobId: { not: null } });
    expect(asked.status.in).toContain('SCHEDULED');
    for (const over of ['CANCELLED', 'COMPLETED', 'TECHNICIAN_SUBMITTED']) expect(asked.status.in).not.toContain(over);
  });

  it('leaves out a visit whose work order the maintenance app has as finished', async () => {
    const { prisma, service } = database(['1']);
    prisma.inspection.findMany.mockResolvedValue([
      {
        id: 'wo-1',
        jobberJobId: 'job-1',
        workOrderImports: [{ payload: { work_order: { service_status: 'COMPLETED - VERIFIED - WAITING ON BILL' } } }],
      },
    ]);
    prisma.jobberRecord.findMany.mockResolvedValue([]);

    await expect(service.list(ORG, NOW)).resolves.toMatchObject({ visits: [] });
  });

  it('reads no visit at all when no work order is still to come, and nothing more when theirs have none unscheduled', async () => {
    const idle = database(['1']);
    idle.prisma.inspection.findMany.mockResolvedValue([]);
    await expect(idle.service.list(ORG, NOW)).resolves.toEqual({ visits: [], more: false, readAt: NOW.toISOString() });
    expect(idle.prisma.$queryRaw).not.toHaveBeenCalled();

    const none = database([]);
    await expect(none.service.list(ORG, NOW)).resolves.toEqual({ visits: [], more: false, readAt: NOW.toISOString() });
    expect(none.prisma.jobberVisitImport.findMany).not.toHaveBeenCalled();
  });

  it('says when there were more than it carries', async () => {

    const many = database(Array.from({ length: UNSCHEDULED_MOST + 1 }, (_, index) => `v-${index}`));
    const read = await many.service.list(ORG, NOW);
    expect(read.more).toBe(true);
    expect(many.prisma.jobberVisitImport.findMany.mock.calls[0][0].where.jobberVisitId.in).toHaveLength(UNSCHEDULED_MOST);
  });
});
