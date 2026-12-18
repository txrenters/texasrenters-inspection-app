import { ApplicationError } from '../src/common/errors';
import { DAILY_CEILING, JobberVisitDetailsService } from '../src/integrations/jobber/jobber-visit-details.service';

const ORG = '30000000-0000-4000-8000-000000000001';
const NOW = new Date('2026-11-25T18:00:00.000Z');

const node = {
  id: 'v-44796',
  title: '1204 Cedar Hollow Dr - 1204 Cedar Hollow Dr - Zone 2 - General Maintenance - #44796',
  instructions: '  Pest control - Seeing an influx of spiders and ants around the home.\n\nTenant: Jordan Example  ',
  startAt: '2026-11-25T06:00:00Z',
  allDay: true,
  completedAt: null,
  incompleteJobFormsCount: 1,
  job: { jobNumber: 21118, title: 'General Maintenance', jobberWebUri: 'https://secure.getjobber.com/work_orders/1' },
  client: { name: 'Jordan Example', defaultPhones: '5555550100', defaultEmails: ['jordan@example.test'], jobberWebUri: null },
  property: { address: { street1: '1204 Cedar Hollow Dr', street2: null, city: 'Springfield', province: 'Texas', postalCode: '77000' } },
  assignedUsers: { nodes: [{ name: { full: 'Emanuel Hall' } }] },
  notes: { totalCount: 1, nodes: [{ message: 'Gate code 1234', createdAt: '2026-11-24T15:00:00Z' }] },
};

const files = {
  totalCount: 4,
  nodes: [
    { fileName: 'before.jpg', contentType: 'image/jpeg', url: 'https://files.example.test/before.jpg', createdAt: '2026-11-24T15:00:00Z' },
    { fileName: 'walk.mp4', contentType: 'video/mp4', url: 'https://files.example.test/walk.mp4', createdAt: null },
    { fileName: 'plain.jpg', contentType: 'image/jpeg', url: 'http://files.example.test/plain.jpg', createdAt: null },
    { fileName: 'gone.jpg', contentType: 'image/jpeg', url: null, createdAt: null },
  ],
};

function service({
  stored = true,
  lineItems = 'ok' as 'ok' | 'fail',
  noteFiles = 'ok' as 'ok' | 'fail',
  noteAuthors = 'ok' as 'ok' | 'fail',
  visit = node as Record<string, unknown>,
  attachments = files as { totalCount: number; nodes: unknown[] },
  authors = [] as unknown[],
} = {}) {
  const prisma = { jobberVisitImport: { findFirst: jest.fn().mockResolvedValue(stored ? { id: 'row-1' } : null) } };
  const request = jest.fn((_org: string, query: string) => {
    if (query.includes('VisitLineItems')) {
      if (lineItems === 'fail') return Promise.reject(new Error("Field 'totalPrice' doesn't exist"));
      return Promise.resolve({ visits: { nodes: [{ lineItems: { nodes: [{ name: 'Pest control', description: null, quantity: 1, totalPrice: 95 }] } }] } });
    }
    if (query.includes('VisitNoteFiles')) {
      if (noteFiles === 'fail') return Promise.reject(new Error("Field 'noteAttachments' doesn't exist"));
      return Promise.resolve({ visits: { nodes: [{ job: { noteAttachments: attachments } }] } });
    }
    if (query.includes('VisitNoteAuthors')) {
      if (noteAuthors === 'fail') return Promise.reject(new Error("Field 'createdBy' doesn't exist"));
      return Promise.resolve({ visits: { nodes: [{ notes: { nodes: authors } }] } });
    }
    return Promise.resolve({ visits: { nodes: [visit] } });
  });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return { details: new JobberVisitDetailsService(prisma as any, { request } as any), request, prisma };
}

describe("a visit's details from Jobber (2026-11-25)", () => {
  it("reads what Jobber's Visit details window shows, and writes nothing", async () => {
    const { details, request } = service();
    const result = await details.details(ORG, 'v-44796', NOW);

    expect(result).toMatchObject({
      title: node.title,
      completed: false,
      startAt: null,
      date: '2026-11-25',
      addressLines: ['1204 Cedar Hollow Dr', 'Springfield, Texas 77000'],
      instructions: 'Pest control - Seeing an influx of spiders and ants around the home.\n\nTenant: Jordan Example',
      job: { id: null, number: '21118', title: 'General Maintenance' },
      team: ['Emanuel Hall'],
      client: { name: 'Jordan Example', phones: ['5555550100'], emails: ['jordan@example.test'] },
      notesTotal: 1,
      checklistsToDo: 1,
      lineItems: [{ name: 'Pest control', quantity: 1, totalPrice: 95 }],
    });
    // The note, with the picture added with it; a file with no note near it is a note of its own, as in Jobber.
    expect(result.notes[0]).toMatchObject({ message: 'Gate code 1234', files: [{ name: 'before.jpg' }] });
    expect(result.notes).toHaveLength(2);
    for (const [, query] of request.mock.calls) expect(query).not.toMatch(/mutation/);
  });

  it('reads Jobber again only after five minutes', async () => {
    const { details, request } = service();
    await details.details(ORG, 'v-44796', NOW);
    await details.details(ORG, 'v-44796', new Date(NOW.getTime() + 4 * 60_000));
    expect(request).toHaveBeenCalledTimes(4); // one open: the details, the line items, the notes' files and who wrote them

    await details.details(ORG, 'v-44796', new Date(NOW.getTime() + 6 * 60_000));
    expect(request).toHaveBeenCalledTimes(8);
  });

  it('keeps the rest when the line items cannot be read', async () => {
    const { details } = service({ lineItems: 'fail' });
    const result = await details.details(ORG, 'v-44796', NOW);
    expect(result.lineItems).toBeNull();
    expect(result.instructions).toContain('Pest control');
  });

  /** The office, 2026-12-03: "in jobber there is attachment, its either pictures or video, can we also include it here". */
  it("reads the files on the job's notes, and shows only a link Jobber gave over HTTPS", async () => {
    const { details } = service();
    const result = await details.details(ORG, 'v-44796', NOW);
    expect(result.noteFiles).toEqual([
      { name: 'before.jpg', contentType: 'image/jpeg', url: 'https://files.example.test/before.jpg', createdAt: '2026-11-24T15:00:00Z' },
      { name: 'walk.mp4', contentType: 'video/mp4', url: 'https://files.example.test/walk.mp4', createdAt: null },
    ]);
    expect(result.noteFilesTotal).toBe(4);
  });

  it('keeps the rest when the files cannot be read', async () => {
    const { details } = service({ noteFiles: 'fail' });
    const result = await details.details(ORG, 'v-44796', NOW);
    expect(result.noteFiles).toBeNull();
    expect(result.notes).toEqual([{ message: 'Gate code 1234', createdAt: '2026-11-24T15:00:00Z', author: null, files: [] }]);
    expect(result.lineItems).toHaveLength(1);
  });

  /** The office, 2026-12-18, with Jobber's Notes tab beside this app's: "make jobber and the inspection app the same as possible". */
  it("lists the notes as Jobber's Notes tab does: newest first, who wrote each, and each note's own pictures", async () => {
    const at = (name: string, createdAt: string) => ({ fileName: name, contentType: 'image/jpeg', url: `https://files.example.test/${name}`, createdAt });
    const { details } = service({
      visit: {
        ...node,
        notes: {
          totalCount: 3,
          nodes: [
            { id: 'n-tape', message: 'Taped off the ceilings', createdAt: '2026-12-15T00:02:00Z' },
            // A note of pictures alone: no words, and a note all the same.
            { id: 'n-bins', message: '', createdAt: '2026-12-11T01:00:00Z' },
            { id: 'n-paint', message: ' Painting complete ', createdAt: '2026-12-18T04:57:00Z' },
          ],
        },
      },
      attachments: {
        totalCount: 4,
        nodes: [
          at('tape-1.jpg', '2026-12-15T00:02:20Z'),
          at('paint-1.jpg', '2026-12-18T04:57:05Z'),
          at('paint-2.jpg', '2026-12-18T04:57:40Z'),
          at('bins-1.jpg', '2026-12-11T01:00:30Z'),
        ],
      },
      authors: [
        { id: 'n-tape', createdBy: { name: { full: 'Ada Example' } } },
        { id: 'n-paint', createdBy: { name: { full: ' Ada Example ' } } },
        { id: 'n-bins', createdBy: { name: { full: 'Zoe Example' } } },
      ],
    });
    const result = await details.details(ORG, 'v-44796', NOW);

    expect(result.notes.map((note) => [note.message, note.author, note.createdAt, (note.files ?? []).map((file) => file.name)])).toEqual([
      ['Painting complete', 'Ada Example', '2026-12-18T04:57:00Z', ['paint-1.jpg', 'paint-2.jpg']],
      ['Taped off the ceilings', 'Ada Example', '2026-12-15T00:02:00Z', ['tape-1.jpg']],
      ['', 'Zoe Example', '2026-12-11T01:00:00Z', ['bins-1.jpg']],
    ]);
    expect(result.notesTotal).toBe(3);
  });

  it('leaves the notes unnamed, and keeps the rest, when who wrote them cannot be read', async () => {
    const { details } = service({ noteAuthors: 'fail' });
    const result = await details.details(ORG, 'v-44796', NOW);
    expect(result.notes[0]).toMatchObject({ message: 'Gate code 1234', author: null });
    expect(result.noteFiles).toHaveLength(2);
  });

  it("never reads Jobber for a visit the sync does not have for the organization", async () => {
    const { details, request } = service({ stored: false });
    await expect(details.details(ORG, 'v-other', NOW)).rejects.toMatchObject({ code: 'JOBBER_VISIT_NOT_FOUND' });
    expect(request).not.toHaveBeenCalled();
  });

  it('stops reading Jobber for the day at the ceiling, however many visits are opened', async () => {
    const { details, request } = service();
    for (let index = 0; index < DAILY_CEILING; index += 1) await details.details(ORG, `v-${index}`, NOW);
    const error = await details.details(ORG, 'v-one-more', NOW).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ApplicationError);
    expect(error).toMatchObject({ code: 'JOBBER_DETAILS_CEILING' });
    expect(request).toHaveBeenCalledTimes(DAILY_CEILING * 4);

    // The next Texas day starts again.
    await details.details(ORG, 'v-one-more', new Date('2026-11-26T18:00:00.000Z'));
    expect(request).toHaveBeenCalledTimes(DAILY_CEILING * 4 + 4);
  });
});
