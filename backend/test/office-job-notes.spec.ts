import { UserRole } from '@texasrenters/shared';

import type { AuthenticatedUser } from '../src/common/auth';
import { OfficeJobNotesService, jobberNotes } from '../src/technician/office-job-notes.service';

/**
 * The office's notes on a visit's job, read by the technician on it (the
 * office, 2026-12-29: "make it show to techniciamn"). People, jobs and words
 * invented; the database is a stub.
 */

const ORG = '10000000-0000-4000-8000-000000000001';
const TECH = '20000000-0000-4000-8000-00000000000a';
const VISIT = '30000000-0000-4000-8000-000000000001';
const JOB = 'Z2lkOi8vSm9iYmVyL0pvYi8xMjM0NQ==';

const technician: AuthenticatedUser = {
  id: TECH,
  authUserId: 'auth-tech',
  organizationId: ORG,
  displayName: 'Ada Lane',
  roles: [UserRole.INSPECTION_TECHNICIAN],
  permissions: [],
  mustChangePassword: false,
  principalType: 'USER',
};

type Row = Record<string, unknown>;

function harness(visit: Row | null, options: { own?: Row[]; payload?: unknown } = {}) {
  const asked: Record<string, Row[]> = { inspection: [], jobPageNote: [], jobberRecord: [] };
  const db = {
    inspection: { findFirst: jest.fn(async (args: Row) => (asked.inspection!.push(args), visit)) },
    jobPageNote: { findMany: jest.fn(async (args: Row) => (asked.jobPageNote!.push(args), options.own ?? [])) },
    jobberRecord: {
      findFirst: jest.fn(async (args: Row) => (asked.jobberRecord!.push(args), options.payload === undefined ? null : { payload: options.payload })),
    },
    userProfile: { findMany: jest.fn(async () => [{ id: 'office-1', displayName: 'John Example' }]) },
  };
  return { service: new OfficeJobNotesService(db as never), db, asked };
}

const own = (id: string, text: string, minute: number, files = 0): Row => ({
  id,
  text,
  authorId: 'office-1',
  createdAt: new Date(Date.UTC(2026, 11, 29, 15, minute)),
  _count: { files },
});

describe('the office’s notes on a visit’s job, on the phone', () => {
  it('are every note on the job, this app’s and the copy of Jobber’s, newest first', async () => {
    const { service } = harness(
      { jobberJobId: JOB, jobberCompanionOf: null },
      {
        own: [own('n-2', 'Bring the long ladder.', 30, 2), own('n-1', 'Gate code changed.', 5)],
        payload: {
          notes: {
            nodes: [
              { id: 'jn-1', message: ' Tenant asked for Tuesday, first visit of the day. ', createdAt: '2026-12-17T20:38:00Z' },
              { id: 'jn-2', message: 'Call before arriving.', createdAt: '2026-12-29T15:10:00Z' },
              { id: 'jn-3', message: '   ', createdAt: '2026-12-29T15:11:00Z' },
            ],
          },
        },
      },
    );
    const { notes } = await service.mine(technician, VISIT);
    expect(notes.map((note) => [note.source, note.text, note.author, note.files])).toEqual([
      ['APP', 'Bring the long ladder.', 'John Example', 2],
      ['JOBBER', 'Call before arriving.', null, 0],
      ['APP', 'Gate code changed.', 'John Example', 0],
      ['JOBBER', 'Tenant asked for Tuesday, first visit of the day.', null, 0],
    ]);
    expect(notes[3]).toMatchObject({ id: 'jobber:jn-1', createdAt: '2026-12-17T20:38:00.000Z' });
  });

  it('are read only for a visit the technician is on now, in their organization, by the visit’s own job', async () => {
    const { service, asked } = harness({ jobberJobId: JOB, jobberCompanionOf: null });
    await service.mine(technician, VISIT);
    expect(asked.inspection![0]!.where).toMatchObject({
      id: VISIT,
      organizationId: ORG,
      assignments: { some: { technicianId: TECH, isCurrent: true } },
    });
    expect(asked.jobPageNote![0]!.where).toEqual({ organizationId: ORG, jobberJobId: JOB });
    expect(asked.jobberRecord![0]!.where).toMatchObject({ organizationId: ORG, kind: 'JOB', jobberId: JOB });
  });

  it('are not found for a visit that is not theirs, and nothing of any job is read', async () => {
    const { service, db } = harness(null);
    await expect(service.mine(technician, VISIT)).rejects.toMatchObject({ code: 'ASSIGNED_INSPECTION_NOT_FOUND' });
    expect(db.jobPageNote.findMany).not.toHaveBeenCalled();
    expect(db.jobberRecord.findFirst).not.toHaveBeenCalled();
  });

  it('are none for a visit in no Jobber job, and the job of the visit it was booked beside otherwise', async () => {
    const none = harness({ jobberJobId: null, jobberCompanionOf: null });
    expect(await none.service.mine(technician, VISIT)).toEqual({ notes: [] });
    expect(none.db.jobPageNote.findMany).not.toHaveBeenCalled();

    const beside = harness({ jobberJobId: null, jobberCompanionOf: { jobberJobId: JOB } }, { own: [own('n-1', 'Gate code changed.', 5)] });
    expect((await beside.service.mine(technician, VISIT)).notes).toHaveLength(1);
    expect(beside.asked.jobPageNote![0]!.where).toEqual({ organizationId: ORG, jobberJobId: JOB });
  });

  it('read a copy of Jobber’s that is not the shape expected as no notes, never an error', () => {
    expect(jobberNotes(null)).toEqual([]);
    expect(jobberNotes({ notes: 'no' })).toEqual([]);
    expect(jobberNotes({ notes: { nodes: [null, { message: 7 }, { message: 'Kept', createdAt: 'not a date' }] } })).toEqual([
      { id: 'jobber:2', source: 'JOBBER', text: 'Kept', author: null, createdAt: null, files: 0 },
    ]);
  });
});
