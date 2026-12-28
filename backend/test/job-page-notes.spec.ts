import { JOB_PAGE_NOTE_MAX, JOB_PAGE_NOTE_MOST_FILES, UserRole } from '@texasrenters/shared';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import type { AuthenticatedUser } from '../src/common/auth';
import { JobPageNoteDto } from '../src/job-costs/job-page-notes.controller';
import { JobPageNotesService, noteFileKey } from '../src/job-costs/job-page-notes.service';

/**
 * Notes left on a Jobber job's page in this app (the office, 2026-12-28, with
 * Jobber's Notes card: "can we add a note add icon here the same as jobber?").
 * People, jobs and words invented; the database and the file storage are stubs.
 */

const ORG = '10000000-0000-4000-8000-000000000001';
const JOB = 'Z2lkOi8vSm9iYmVyL0pvYi8xMjM0NQ==';
const OFFICE = '20000000-0000-4000-8000-00000000000f';
const OTHER = '20000000-0000-4000-8000-00000000000a';

const person = (id: string, name: string): AuthenticatedUser => ({
  id,
  authUserId: `auth-${id}`,
  organizationId: ORG,
  displayName: name,
  roles: [UserRole.PROPERTY_ADMIN],
  permissions: ['inspections:read', 'inspections:manage'],
  mustChangePassword: false,
  principalType: 'USER',
});
const office = person(OFFICE, 'Office Person');
const other = person(OTHER, 'Ada Lane');

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0]);
const upload = (buffer = JPEG, name = 'panel.jpg') => ({ originalname: name, mimetype: 'image/jpeg', size: buffer.length, buffer });

type Row = Record<string, unknown>;

function harness(options: { knownJob?: boolean; durable?: boolean } = {}) {
  const audits: Row[] = [];
  const notes: Row[] = [];
  const files: Row[] = [];
  const stored = new Map<string, Buffer>();
  let tick = 0;
  const out = (note: Row) => ({ ...note, files: files.filter((file) => file.noteId === note.id) });
  const db: Record<string, unknown> = {
    $queryRaw: jest.fn(async () => (options.knownJob === false ? [] : [{ found: 1 }])),
    userProfile: {
      findMany: jest.fn(async ({ where }: { where: { id: { in: string[] } } }) =>
        [
          { id: OFFICE, displayName: 'Office Person' },
          { id: OTHER, displayName: 'Ada Lane' },
        ].filter((each) => where.id.in.includes(each.id)),
      ),
    },
    jobPageNote: {
      create: jest.fn(async ({ data }: { data: Row }) => {
        const row = { editedAt: null, ...data, createdAt: new Date(Date.UTC(2026, 11, 28, 15, tick++)) };
        notes.push(row);
        return out(row);
      }),
      findMany: jest.fn(async ({ where }: { where: Row }) =>
        notes
          .filter((note) => note.organizationId === where.organizationId && note.jobberJobId === where.jobberJobId)
          .sort((a, b) => (b.createdAt as Date).getTime() - (a.createdAt as Date).getTime())
          .map(out),
      ),
      findFirst: jest.fn(async ({ where }: { where: Row }) => {
        const row = notes.find((note) => note.id === where.id && note.organizationId === where.organizationId);
        return row ? { ...row } : null;
      }),
      findUniqueOrThrow: jest.fn(async ({ where }: { where: Row }) => out(notes.find((note) => note.id === where.id)!)),
      update: jest.fn(async ({ where, data }: { where: Row; data: Row }) => {
        const row = notes.find((note) => note.id === where.id)!;
        Object.assign(row, data);
        return out(row);
      }),
      delete: jest.fn(async ({ where }: { where: Row }) => {
        notes.splice(notes.findIndex((note) => note.id === where.id), 1);
        for (let at = files.length - 1; at >= 0; at -= 1) if (files[at]!.noteId === where.id) files.splice(at, 1);
      }),
    },
    jobPageNoteFile: {
      count: jest.fn(async ({ where }: { where: Row }) => files.filter((file) => file.noteId === where.noteId).length),
      create: jest.fn(async ({ data }: { data: Row }) => void files.push({ ...data, createdAt: new Date() })),
      findMany: jest.fn(async ({ where }: { where: Row }) => files.filter((file) => file.noteId === where.noteId)),
      findFirst: jest.fn(async ({ where }: { where: Row }) => files.find((file) => file.id === where.id && file.organizationId === where.organizationId) ?? null),
    },
    auditLog: { create: jest.fn(async ({ data }: { data: Row }) => void audits.push(data)) },
  };
  db.$transaction = jest.fn(async (work: (tx: unknown) => unknown) => work(db));
  const storage = {
    durable: jest.fn(() => options.durable !== false),
    put: jest.fn(async (key: string, bytes: Buffer) => void stored.set(key, bytes)),
    delete: jest.fn(async (key: string) => void stored.delete(key)),
    get: jest.fn(async (key: string) => stored.get(key)),
    signedUrl: jest.fn(async (key: string) => `https://files.example/${key}`),
  };
  const service = new JobPageNotesService(db as never, storage as never);
  return { service, db, storage, audits, notes, files, stored };
}

describe('notes left on a Jobber job’s page', () => {
  it('are kept with who wrote them and listed newest first, with nothing asked of Jobber', async () => {
    const { service, audits } = harness();
    const first = await service.add(office, JOB, { text: '  Called the tenant, gate code is on file.  ' });
    await service.add(other, JOB, { text: 'Part ordered.' });

    expect(first).toMatchObject({ text: 'Called the tenant, gate code is on file.', author: { id: OFFICE, name: 'Office Person' }, editedAt: null, files: [] });
    const listed = await service.list(office, JOB);
    expect(listed.notes.map((note) => note.text)).toEqual(['Part ordered.', 'Called the tenant, gate code is on file.']);
    expect(listed.notes[0]!.author).toEqual({ id: OTHER, name: 'Ada Lane' });
    // The record says a note was written and how long, not what it said.
    expect(audits[0]).toMatchObject({ organizationId: ORG, action: 'JOB_PAGE_NOTE_ADDED', entityType: 'JobPageNote', metadata: { jobberJobId: JOB, length: 40 } });
    expect(JSON.stringify(audits)).not.toContain('gate code');
  });

  it('are refused empty, too long, or for a job the sync does not have', async () => {
    const { service, notes } = harness();
    await expect(service.add(office, JOB, { text: '   ' })).rejects.toMatchObject({ code: 'JOB_PAGE_NOTE_INVALID' });
    await expect(service.add(office, JOB, { text: 'x'.repeat(JOB_PAGE_NOTE_MAX + 1) })).rejects.toMatchObject({ code: 'JOB_PAGE_NOTE_INVALID' });
    expect(notes).toHaveLength(0);

    const unknown = harness({ knownJob: false });
    await expect(unknown.service.add(office, JOB, { text: 'A note.' })).rejects.toMatchObject({ code: 'JOBBER_JOB_NOT_FOUND' });
    await expect(unknown.service.list(office, JOB)).rejects.toMatchObject({ code: 'JOBBER_JOB_NOT_FOUND' });
    expect(unknown.notes).toHaveLength(0);
  });

  it('are changed and deleted only by whoever wrote them', async () => {
    const { service, notes, audits } = harness();
    const note = await service.add(office, JOB, { text: 'First words.' });

    await expect(service.change(other, note.id, { text: 'Mine now.' })).rejects.toMatchObject({ code: 'JOB_PAGE_NOTE_NOT_YOURS' });
    await expect(service.remove(other, note.id)).rejects.toMatchObject({ code: 'JOB_PAGE_NOTE_NOT_YOURS' });
    expect(notes[0]!.text).toBe('First words.');

    const changed = await service.change(office, note.id, { text: 'Better words.' });
    expect(changed.text).toBe('Better words.');
    expect(changed.editedAt).not.toBeNull();
    await expect(service.remove(office, note.id)).resolves.toEqual({ id: note.id, removed: true });
    expect(notes).toHaveLength(0);
    expect(audits.map((audit) => audit.action)).toEqual(['JOB_PAGE_NOTE_ADDED', 'JOB_PAGE_NOTE_CHANGED', 'JOB_PAGE_NOTE_REMOVED']);
  });

  it('are not found from another organization', async () => {
    const { service } = harness();
    const note = await service.add(office, JOB, { text: 'Ours.' });
    const stranger = { ...office, organizationId: '10000000-0000-4000-8000-0000000000ff' };
    await expect(service.change(stranger, note.id, { text: 'Theirs.' })).rejects.toMatchObject({ code: 'JOB_PAGE_NOTE_NOT_FOUND' });
    await expect(service.remove(stranger, note.id)).rejects.toMatchObject({ code: 'JOB_PAGE_NOTE_NOT_FOUND' });
  });
});

describe('files on a note', () => {
  it('are kept in the private storage under this app’s own ids, and opened by a short link', async () => {
    const { service, stored, files } = harness();
    const note = await service.add(office, JOB, { text: 'Photo of the panel.' });
    const withFile = await service.attach(office, note.id, upload());

    expect(withFile.files).toEqual([{ id: expect.any(String), fileName: 'panel.jpg', contentType: 'image/jpeg', sizeBytes: JPEG.length }]);
    const key = noteFileKey(ORG, note.id, withFile.files[0]!.id);
    expect([...stored.keys()]).toEqual([key]);
    expect(files[0]).toMatchObject({ organizationId: ORG, noteId: note.id, storageKey: key });
    await expect(service.fileLink(office, withFile.files[0]!.id)).resolves.toEqual({ url: `https://files.example/${key}` });

    const stranger = { ...office, organizationId: '10000000-0000-4000-8000-0000000000ff' };
    await expect(service.fileLink(stranger, withFile.files[0]!.id)).rejects.toMatchObject({ code: 'JOB_NOTE_FILE_NOT_FOUND' });
  });

  it('are refused when not a photo or PDF, when not the writer’s note, and past ten, leaving nothing stored', async () => {
    const { service, stored, storage } = harness();
    const note = await service.add(office, JOB, { text: 'Photos.' });

    await expect(service.attach(office, note.id, upload(Buffer.from('MZ not a picture'), 'tool.exe'))).rejects.toMatchObject({ code: 'JOB_NOTE_FILE_INVALID' });
    await expect(service.attach(other, note.id, upload())).rejects.toMatchObject({ code: 'JOB_PAGE_NOTE_NOT_YOURS' });
    expect(storage.put).not.toHaveBeenCalled();

    for (let at = 0; at < JOB_PAGE_NOTE_MOST_FILES; at += 1) await service.attach(office, note.id, upload());
    await expect(service.attach(office, note.id, upload())).rejects.toMatchObject({ code: 'JOB_NOTE_FILES_FULL' });
    // The eleventh was written before it was counted, and taken away again.
    expect(stored.size).toBe(JOB_PAGE_NOTE_MOST_FILES);
  });

  it('are taken out of the storage with their note', async () => {
    const { service, stored } = harness();
    const note = await service.add(office, JOB, { text: 'Two photos.' });
    await service.attach(office, note.id, upload());
    await service.attach(office, note.id, upload());
    expect(stored.size).toBe(2);
    await service.remove(office, note.id);
    expect(stored.size).toBe(0);
  });

  it('are refused where there is no private storage, before anything is written', async () => {
    const { service, storage } = harness({ durable: false });
    const note = await service.add(office, JOB, { text: 'A photo.' });
    await expect(service.attach(office, note.id, upload())).rejects.toMatchObject({ code: 'JOB_NOTE_FILE_STORAGE_NOT_CONFIGURED' });
    expect(storage.put).not.toHaveBeenCalled();
  });
});

describe('what the page may send as a note', () => {
  const problems = (body: unknown) => validate(plainToInstance(JobPageNoteDto, body));
  it('is words, some and not too many', async () => {
    await expect(problems({ text: 'A note.' })).resolves.toHaveLength(0);
    await expect(problems({ text: '' })).resolves.not.toHaveLength(0);
    await expect(problems({ text: 'x'.repeat(JOB_PAGE_NOTE_MAX + 1) })).resolves.not.toHaveLength(0);
    await expect(problems({})).resolves.not.toHaveLength(0);
  });
});
