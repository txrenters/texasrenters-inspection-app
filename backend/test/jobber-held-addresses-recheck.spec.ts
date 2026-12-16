import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { buildBuildingIndex } from '../src/integrations/jobber/jobber.address';
import { JobberMappingService, jobberPropertyOf } from '../src/integrations/jobber/jobber.mapping.service';
import {
  JOBBER_VISIT_NOT_REPLAYED,
  JobberSyncWorker,
  type JobberSyncResult,
} from '../src/workers/jobber-sync/jobber-sync.worker';

/**
 * Held addresses asked again, and the finished visits behind them brought in
 * (2026-12-16).
 *
 * A link was decided when the sync read one of its visits, and the sync reads
 * seven days back. A finished move-in from March sat in "Properties to map"
 * saying no active property matched, on a day its property was active here
 * with that very address: nothing asked again once the visit had aged out of
 * the window. And had somebody linked it by hand, the visit would have been
 * released and then read by nothing, so the move-in still never came in.
 *
 * Invented addresses throughout.
 */

const ORG = 'org-1';
const building = { id: 'building-1', name: '12 Mockwood Ct', addressLine1: '12 Mockwood Court', postalCode: '77099-1234' };
const active = buildBuildingIndex([building]);
const nothingActive = buildBuildingIndex([]);

/** Only what a held visit's payload needs: one stored before a field was added must still be read. */
const payload = (propertyId = 'jobber-property-1') => ({
  client: { id: 'client-1', name: 'A Tenant' },
  property: {
    id: propertyId,
    address: { street1: '12 Mockwood Ct', street2: null, city: 'Houston', province: 'TX', postalCode: '77099-1234' },
  },
});

type HeldLink = {
  id: string;
  jobberPropertyId: string;
  status: 'UNMATCHED' | 'AMBIGUOUS';
  propertywareBuildingId: string | null;
  visitImports: { payload: unknown }[];
};

const held = (over: Partial<HeldLink> = {}): HeldLink => ({
  id: 'link-1',
  jobberPropertyId: 'jobber-property-1',
  status: 'UNMATCHED',
  propertywareBuildingId: null,
  visitImports: [{ payload: payload() }],
  ...over,
});

function mappingWith(links: HeldLink[], activeUnits = 0) {
  const db = {
    jobberPropertyLink: {
      findMany: jest.fn().mockResolvedValue(links),
      findUnique: jest.fn(
        async ({ where }: { where: { organizationId_jobberPropertyId: { jobberPropertyId: string } } }) =>
          links.find((link) => link.jobberPropertyId === where.organizationId_jobberPropertyId.jobberPropertyId) ??
          null,
      ),
      upsert: jest.fn(async ({ update }: { update: Record<string, unknown> }) => ({ id: 'link-1', ...update })),
    },
    propertywareUnit: { count: jest.fn().mockResolvedValue(activeUnits) },
    invoice: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
  };
  return { mapping: new JobberMappingService(db as never), db };
}

describe('a held address, asked again', () => {
  it('is linked once a property with its address is active, from the visit it stored', async () => {
    const { mapping, db } = mappingWith([held()]);

    const rechecked = await mapping.recheckHeld(ORG, active);

    expect(rechecked).toEqual({ asked: 1, changed: 1, linked: ['link-1'] });
    expect(db.jobberPropertyLink.upsert.mock.calls[0][0].update).toMatchObject({
      status: 'LINKED',
      propertywareBuildingId: 'building-1',
    });
  });

  it('writes nothing while the answer is the same, so the queue keeps its order', async () => {
    // The queue lists newest first by `updatedAt`; re-stamping every row every
    // five minutes would make that order mean nothing.
    const { mapping, db } = mappingWith([held()]);

    expect(await mapping.recheckHeld(ORG, nothingActive)).toEqual({ asked: 1, changed: 0, linked: [] });
    expect(db.jobberPropertyLink.upsert).not.toHaveBeenCalled();
  });

  it('leaves a property with units waiting for a person to choose the unit, untouched', async () => {
    const { mapping, db } = mappingWith(
      [held({ status: 'AMBIGUOUS', propertywareBuildingId: 'building-1' })],
      2,
    );

    expect(await mapping.recheckHeld(ORG, active)).toEqual({ asked: 1, changed: 0, linked: [] });
    expect(db.jobberPropertyLink.upsert).not.toHaveBeenCalled();
  });

  it('is said again when its property stops being active, as the sync would say it', async () => {
    const { mapping, db } = mappingWith([held({ status: 'AMBIGUOUS', propertywareBuildingId: 'building-1' })]);

    expect(await mapping.recheckHeld(ORG, nothingActive)).toEqual({ asked: 1, changed: 1, linked: [] });
    expect(db.jobberPropertyLink.upsert.mock.calls[0][0].update).toMatchObject({
      status: 'UNMATCHED',
      propertywareBuildingId: null,
    });
  });

  it('reads only unanswered rows with a visit still waiting, never a person`s answer', async () => {
    const { mapping, db } = mappingWith([]);
    await mapping.recheckHeld(ORG, active);

    const where = db.jobberPropertyLink.findMany.mock.calls[0][0].where;
    expect(where.status.in).toEqual(['UNMATCHED', 'AMBIGUOUS']);
    expect(where.visitImports.some.status.in).toEqual(['PENDING', 'UNMATCHED_PROPERTY']);
  });

  it('passes over a stored visit naming another property, or none', async () => {
    const { mapping, db } = mappingWith([
      held({ visitImports: [{ payload: payload('jobber-property-2') }] }),
      held({ id: 'link-2', jobberPropertyId: 'jobber-property-3', visitImports: [{ payload: null }] }),
      held({ id: 'link-3', jobberPropertyId: 'jobber-property-4', visitImports: [] }),
    ]);

    expect(await mapping.recheckHeld(ORG, active)).toEqual({ asked: 3, changed: 0, linked: [] });
    expect(db.jobberPropertyLink.upsert).not.toHaveBeenCalled();
  });
});

describe('what a visit says about its property', () => {
  it('reads the address the way the sync always has, province as the state', () => {
    expect(jobberPropertyOf(payload().property, payload().client)).toEqual({
      jobberPropertyId: 'jobber-property-1',
      jobberClientId: 'client-1',
      jobberClientName: 'A Tenant',
      addressLine1: '12 Mockwood Ct',
      addressLine2: null,
      city: 'Houston',
      state: 'TX',
      postalCode: '77099-1234',
    });
  });

  it('is what the sync reads too, so the two cannot ask different questions', () => {
    const worker = readFileSync(join(__dirname, '..', 'src', 'workers', 'jobber-sync', 'jobber-sync.worker.ts'), 'utf8');
    expect(worker).toContain('jobberPropertyOf(visit.property, visit.client)');
  });
});

const result = (): JobberSyncResult => ({
  correlationId: 'c1',
  visitsSeen: 0,
  imported: 0,
  rescheduled: 0,
  unmatched: 0,
  rejected: 0,
  alreadyComplete: 0,
  notSynced: 0,
  assigned: 0,
  completedFromJobber: 0,
  withdrawn: 0,
  skipped: 0,
  truncated: false,
});

const finished = (id: string, completedAt: string | null = '2026-03-31T19:37:00Z') => ({
  id,
  title: 'Zone 1 - Move in Inspection',
  startAt: '2026-03-31T14:00:00Z',
  completedAt,
  property: payload().property,
});

function workerWith({
  rows = [] as { id: string; jobberVisitId: string }[],
  visits = [] as unknown[],
  refused = new Set<string>(),
} = {}) {
  const prisma = {
    jobberVisitImport: {
      findMany: jest.fn().mockResolvedValue(rows),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
  };
  const client = {
    request: jest.fn().mockResolvedValue({ visits: { nodes: visits, pageInfo: { hasNextPage: false, endCursor: null } } }),
  };
  const mapping = { recheckHeld: jest.fn().mockResolvedValue({ asked: 0, changed: 0, linked: [] }) };
  const worker = new JobberSyncWorker(prisma as never, client as never, mapping as never);
  const logger = (worker as unknown as { logger: { warn: () => void; log: () => void } }).logger;
  const warn = jest.spyOn(logger, 'warn').mockImplementation(() => undefined);
  jest.spyOn(logger, 'log').mockImplementation(() => undefined);
  // Private, like the method under test: standing up the whole visit pipeline
  // would test `processVisit`, which has tests of its own.
  const processVisit = jest
    .spyOn(worker as unknown as { processVisit: (...args: unknown[]) => Promise<void> }, 'processVisit')
    .mockImplementation(async (_org, visit) => {
      if (refused.has((visit as { id: string }).id)) throw new Error('Refused here.');
    });
  const run = () =>
    (
      worker as unknown as {
        recheckHeldAddresses: (...args: unknown[]) => Promise<void>;
      }
    ).recheckHeldAddresses(ORG, active, {}, result(), 'corr-1');
  return { run, prisma, client, mapping, processVisit, warn };
}

describe('the finished visits behind a linked property', () => {
  it('asks Jobber nothing while none is held, which is every run but the one after a link', async () => {
    const { run, client, mapping } = workerWith();
    await run();

    expect(mapping.recheckHeld).toHaveBeenCalledWith(ORG, active);
    expect(client.request).not.toHaveBeenCalled();
  });

  it('asks only for finished visits held behind a linked property and left alone a while', async () => {
    const { run, prisma } = workerWith();
    const before = Date.now();
    await run();

    const query = prisma.jobberVisitImport.findMany.mock.calls[0][0];
    expect(query.where.link).toEqual({ status: 'LINKED' });
    expect(query.where.payload).toEqual({ path: ['completedAt'], string_starts_with: '2' });
    // The sync's own hold, and what a person's Link leaves behind.
    expect(query.where.AND[0].OR).toEqual([
      { status: 'UNMATCHED_PROPERTY', failureCode: 'JOBBER_PROPERTY_UNMATCHED' },
      { status: 'PENDING', failureCode: null },
    ]);
    // A visit the webhook is handling right now is the webhook's.
    const settled = query.where.AND[1].OR[1].lastAttemptAt.lt as Date;
    expect(before - settled.getTime()).toBeGreaterThanOrEqual(10 * 60_000 - 1_000);
    expect(query.take).toBe(25);
  });

  it('fetches them in one request and hands the ones still finished to the sync', async () => {
    const { run, client, processVisit, prisma } = workerWith({
      rows: [
        { id: 'row-1', jobberVisitId: 'visit-1' },
        { id: 'row-2', jobberVisitId: 'visit-2' },
      ],
      visits: [finished('visit-1'), finished('visit-2')],
    });
    await run();

    expect(client.request).toHaveBeenCalledTimes(1);
    expect(client.request.mock.calls[0][2]).toEqual({ ids: ['visit-1', 'visit-2'] });
    expect(processVisit).toHaveBeenCalledTimes(2);
    expect(prisma.jobberVisitImport.updateMany).not.toHaveBeenCalled();
  });

  it('marks one Jobber no longer has, or no longer has finished, so it is asked once', async () => {
    const { run, processVisit, prisma } = workerWith({
      rows: [
        { id: 'row-1', jobberVisitId: 'visit-1' },
        { id: 'row-2', jobberVisitId: 'visit-2' },
      ],
      visits: [finished('visit-2', null)],
    });
    await run();

    expect(processVisit).not.toHaveBeenCalled();
    const marked = prisma.jobberVisitImport.updateMany.mock.calls.map(([call]) => call);
    expect(marked.map((call) => call.where.id)).toEqual(['row-1', 'row-2']);
    for (const call of marked) {
      // Never over an outcome: only a row still held is marked.
      expect(call.where.status.in).toEqual(['UNMATCHED_PROPERTY', 'PENDING']);
      expect(call.data.failureCode).toBe(JOBBER_VISIT_NOT_REPLAYED);
    }
  });

  it('marks one the sync refused, and goes on to the rest', async () => {
    const { run, processVisit, prisma, warn } = workerWith({
      rows: [
        { id: 'row-1', jobberVisitId: 'visit-1' },
        { id: 'row-2', jobberVisitId: 'visit-2' },
      ],
      visits: [finished('visit-1'), finished('visit-2')],
      refused: new Set(['visit-1']),
    });
    await run();

    expect(processVisit).toHaveBeenCalledTimes(2);
    expect(prisma.jobberVisitImport.updateMany).toHaveBeenCalledTimes(1);
    expect(prisma.jobberVisitImport.updateMany.mock.calls[0][0].where.id).toBe('row-1');
    expect(warn).toHaveBeenCalledWith(expect.objectContaining({ event: 'jobber_held_visit_failed' }));
  });

  it('reads nothing back for several as an answer about the query, and marks nothing', async () => {
    const { run, prisma, warn } = workerWith({
      rows: ['1', '2', '3', '4'].map((n) => ({ id: `row-${n}`, jobberVisitId: `visit-${n}` })),
      visits: [],
    });
    await run();

    expect(prisma.jobberVisitImport.updateMany).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(expect.objectContaining({ event: 'jobber_held_visits_found_nothing' }));
  });
});

describe('where it runs', () => {
  const WORKER = readFileSync(join(__dirname, '..', 'src', 'workers', 'jobber-sync', 'jobber-sync.worker.ts'), 'utf8');
  const MAPPING = readFileSync(
    join(__dirname, '..', 'src', 'integrations', 'jobber', 'jobber.mapping.service.ts'),
    'utf8',
  );

  it('runs on the scheduled sync only, not a backfill of a fixed slice', () => {
    // Whitespace-blind: a Windows checkout carries the file with CRLF line ends.
    expect(WORKER).toMatch(/if \(!over\)\s+await this\.recheckHeldAddresses\(/);
  });

  it('asks for exactly what the sync holds and what a person`s Link releases', () => {
    // The query's two conditions are these two writes; if either changes, the
    // visits it leaves behind would never be asked for.
    expect(WORKER).toContain("failureCode: 'JOBBER_PROPERTY_UNMATCHED',");
    expect(MAPPING).toContain(
      'data: { status: JobberVisitImportStatus.PENDING, failureCode: null, failureMessage: null }',
    );
  });
});
