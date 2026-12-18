import { InspectionStatus, WorkOrderDoneOutcome } from '@prisma/client';
import { UserRole } from '@texasrenters/shared';

import type { AuthenticatedUser } from '../src/common/auth';
import {
  doneText,
  parseDoneReading,
  WorkOrderDoneReaderService,
} from '../src/work-orders/work-order-done-reader';
import type { WorkOrderHandoff } from '../src/work-orders/work-order-handoff.schema';

/**
 * Reading a waiting work order's notes and messages summary for whether the
 * work was reported done. People, properties and notes invented; the AI
 * provider is a stubbed fetch.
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

const office: AuthenticatedUser = {
  id: '20000000-0000-4000-8000-000000000009',
  authUserId: 'auth-office',
  organizationId: ORGANIZATION,
  displayName: 'Office Person',
  roles: [UserRole.PROPERTY_ADMIN],
  permissions: ['inspections:assign'],
  mustChangePassword: false,
  principalType: 'USER',
};

const DONE_NOTE = 'Furnace is heating properly: the power switch was off. I switched it on and the furnace now heats. Job is complete.';

function handoff(
  notes: { body: string; date?: string; subject?: string }[] = [],
  summary: string | null = null,
): WorkOrderHandoff {
  return {
    idempotency_key: 'tx-maintenance:work-order:9001',
    source_system: 'tx-maintenance',
    work_order: {
      id: 9001,
      number: 9001,
      is_crystal_creek: false,
      is_emergency: false,
      status: 'Open',
      service_status: 'Scheduled',
      category: 'HVAC',
      description: 'Heat is not working',
      jobber: {},
    },
    property: null,
    outside_customer: null,
    occupied: true,
    tenants: [{ name: 'Pat Tenant', phone: '555-0100', email: 'pat@example.com' }],
    vendors: [],
    notes: notes.map((note) => ({ is_private: true, ...note })),
    messages_summary: summary ? { summary, messages_read: 4, read_at: '2026-12-03T15:00:00.000Z' } : null,
  } as WorkOrderHandoff;
}

function aiAnswers(...answers: string[]) {
  const fetchMock = jest.fn();
  for (const answer of answers)
    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({ content: [{ type: 'text', text: answer }], usage: { input_tokens: 10, output_tokens: 5 } }),
    });
  global.fetch = fetchMock as unknown as typeof fetch;
  return fetchMock;
}

function harness(options: { status?: InspectionStatus; reading?: Record<string, unknown> | null } = {}) {
  let row: Record<string, unknown> | null = options.reading ?? null;
  const audits: Record<string, unknown>[] = [];
  const prisma: Record<string, unknown> = {
    inspection: {
      findFirst: jest.fn(async () => ({ status: options.status ?? InspectionStatus.SCHEDULED, workOrderDoneReading: row })),
    },
    workOrderDoneReading: {
      upsert: jest.fn(async ({ create, update }: { create: Record<string, unknown>; update: Record<string, unknown> }) => {
        row = row ? { ...row, ...update } : create;
        return row;
      }),
      findFirst: jest.fn(async () => row),
      update: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
        row = { ...row, ...data };
        return row;
      }),
    },
    auditLog: { create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => audits.push(data)) },
    $transaction: jest.fn(async (work: (tx: unknown) => Promise<unknown>): Promise<unknown> => work(prisma)),
  };
  const aiSettings = {
    resolve: jest.fn(async () => ({ provider: 'ANTHROPIC', modelId: 'claude-sonnet-5', apiKey: 'test' })),
    recordUsage: jest.fn(async () => undefined),
  };
  const service = new WorkOrderDoneReaderService(prisma as never, aiSettings as never);
  return { service, prisma, aiSettings, audits, row: () => row };
}

describe('doneText', () => {
  it('reads the newest notes first, with their dates, and never the tenants', () => {
    const notes = Array.from({ length: 14 }, (_, index) => ({
      body: `Note number ${index + 1}`,
      date: `2026-11-${String(index + 1).padStart(2, '0')}T12:00:00.000Z`,
    }));
    const text = doneText(handoff(notes, 'Tenant confirmed the heat works now.'));
    expect(text.indexOf('Note number 14')).toBeLessThan(text.indexOf('Note number 13'));
    expect(text).not.toContain('Note number 4\n');
    expect(text).toContain('Note (2026-11-14): Note number 14');
    expect(text).toContain('Messages summary (2026-12-03): Tenant confirmed the heat works now.');
    expect(text).toContain('Status: Open / Scheduled');
    expect(text).not.toMatch(/Pat Tenant|555-0100|pat@example.com/);
  });

  it('is empty when there are no notes and no summary: nothing to read', () => {
    expect(doneText(handoff())).toBe('');
  });
});

describe("the notes on a work order's Jobber job", () => {
  const JOB_NOTE = { message: 'Job completed', createdAt: '2026-12-18T20:05:00.000Z' };

  it('are read beside the maintenance app’s, and alone are enough to read', () => {
    const text = doneText(handoff(), [JOB_NOTE]);
    expect(text).toContain("Technician's job note (2026-12-18): Job completed");
    // No Jobber notes: the text, and so the stored reading's hash, is what it was before.
    expect(doneText(handoff([{ body: 'Parts ordered' }]), [])).toBe(doneText(handoff([{ body: 'Parts ordered' }])));
  });

  it('carry a done reading whose sentence is theirs, with the note’s date', () => {
    expect(parseDoneReading('{"done": true, "quote": "Job completed"}', handoff(), [JOB_NOTE])).toEqual({
      done: true,
      quote: 'Job completed',
      source: 'JOBBER',
      saidOn: new Date('2026-12-18T20:05:00.000Z'),
    });
    // Not in any note: thrown away, as before.
    expect(parseDoneReading('{"done": true, "quote": "Job completed"}', handoff(), [])).toBeNull();
  });

  it('are kept on the reading, and a later hand-off without them is read with the ones kept, at no new AI call', async () => {
    const fetchMock = aiAnswers('{"done": true, "quote": "Job completed"}');
    const { service, row } = harness();

    await service.read({ organizationId: ORGANIZATION }, VISIT, handoff(), [JOB_NOTE]);
    expect(row()).toMatchObject({ outcome: WorkOrderDoneOutcome.DONE, quoteSource: 'JOBBER', jobberNotes: [JOB_NOTE] });

    // The maintenance app sends the same work order again: same text, the same reading.
    await service.read(machine, VISIT, handoff());
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(row()).toMatchObject({ outcome: WorkOrderDoneOutcome.DONE, jobberNotes: [JOB_NOTE] });
  });
});

describe('parseDoneReading', () => {
  const work = handoff([{ body: DONE_NOTE, date: '2026-12-02T18:00:00.000Z' }], 'The tenant asked when someone is coming.');

  it('keeps a done reading whose sentence is in a note, with that note’s date', () => {
    expect(parseDoneReading('{"done": true, "quote": "I switched it on and the furnace now heats. Job is complete."}', work)).toEqual({
      done: true,
      quote: 'I switched it on and the furnace now heats. Job is complete.',
      source: 'NOTE',
      saidOn: new Date('2026-12-02T18:00:00.000Z'),
    });
  });

  it('matches the sentence however its spaces and capitals were copied', () => {
    expect(parseDoneReading('{"done": true, "quote": "job IS   complete."}', work)).toMatchObject({ source: 'NOTE' });
  });

  it('finds a sentence in the messages summary, dated when the summary was written', () => {
    const fromMessages = handoff([], 'The tenant wrote that the heat is working now and thanked the vendor.');
    expect(parseDoneReading('{"done": true, "quote": "the heat is working now"}', fromMessages)).toMatchObject({
      done: true,
      source: 'MESSAGES',
      saidOn: new Date('2026-12-03T15:00:00.000Z'),
    });
  });

  it('throws away a done reading whose sentence is not in the text', () => {
    expect(parseDoneReading('{"done": true, "quote": "The technician replaced the furnace."}', work)).toBeNull();
    expect(parseDoneReading('{"done": true, "quote": ""}', work)).toBeNull();
  });

  it('takes not done as it is, and nothing that is not the answer asked for', () => {
    expect(parseDoneReading('{"done": false, "quote": ""}', work)).toEqual({ done: false });
    expect(parseDoneReading('Sure! It looks finished.', work)).toBeNull();
    expect(parseDoneReading('{"done": "yes"}', work)).toBeNull();
  });
});

describe('WorkOrderDoneReaderService.read', () => {
  afterEach(() => jest.restoreAllMocks());

  it('records a done reading with the sentence', async () => {
    aiAnswers('{"done": true, "quote": "Job is complete."}');
    const { service, row, aiSettings } = harness();
    await service.read(machine, VISIT, handoff([{ body: DONE_NOTE, date: '2026-12-02T18:00:00.000Z' }]));
    expect(row()).toMatchObject({ outcome: WorkOrderDoneOutcome.DONE, quote: 'Job is complete.', quoteSource: 'NOTE' });
    expect(aiSettings.recordUsage).toHaveBeenCalledWith(ORGANIZATION, expect.anything(), 'WORK_ORDER_DONE_READING', expect.anything(), VISIT);
  });

  it('asks the prompt to go by the latest word, so complete-then-still-broken reads as not done', async () => {
    const fetchMock = aiAnswers('{"done": false, "quote": ""}');
    const { service, row } = harness();
    await service.read(
      machine,
      VISIT,
      handoff([
        { body: DONE_NOTE, date: '2026-12-02T18:00:00.000Z' },
        { body: 'Tenant called: still no heat upstairs.', date: '2026-12-04T09:00:00.000Z' },
      ]),
    );
    const prompt = JSON.parse(fetchMock.mock.calls[0][1].body as string).messages[0].content as string;
    expect(prompt).toMatch(/most recent/i);
    const work = prompt.slice(prompt.indexOf('Work order:'));
    expect(work.indexOf('still no heat')).toBeLessThan(work.indexOf('Job is complete'));
    expect(row()).toMatchObject({ outcome: WorkOrderDoneOutcome.NOT_DONE, quote: null });
  });

  it('does not ask again for a re-send with the same notes and summary', async () => {
    const fetchMock = aiAnswers('{"done": true, "quote": "Job is complete."}');
    const { service } = harness();
    const work = handoff([{ body: DONE_NOTE, date: '2026-12-02T18:00:00.000Z' }]);
    await service.read(machine, VISIT, work);
    await service.read(machine, VISIT, work);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('asks nothing when there are no notes and no summary', async () => {
    const fetchMock = aiAnswers();
    const { service, row } = harness();
    await service.read(machine, VISIT, handoff());
    expect(fetchMock).not.toHaveBeenCalled();
    expect(row()).toMatchObject({ outcome: WorkOrderDoneOutcome.NOT_DONE });
  });

  it('reads nothing for a visit that is no longer waiting', async () => {
    const fetchMock = aiAnswers();
    const { service, row } = harness({ status: InspectionStatus.CANCELLED });
    expect(await service.read(machine, VISIT, handoff([{ body: DONE_NOTE }]))).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(row()).toBeNull();
  });

  it('stops at the daily ceiling and records why', async () => {
    process.env.WORK_ORDER_DONE_DAILY_CEILING = '1';
    try {
      const fetchMock = aiAnswers('{"done": false, "quote": ""}');
      const { service, row } = harness();
      await service.read(machine, VISIT, handoff([{ body: 'Parts ordered.' }]));
      await service.read(machine, VISIT, handoff([{ body: 'Parts arrived.' }]));
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(row()).toMatchObject({ outcome: WorkOrderDoneOutcome.DAILY_LIMIT, quote: null });
    } finally {
      delete process.env.WORK_ORDER_DONE_DAILY_CEILING;
    }
  });

  it('records a failed reading as not known, never as done', async () => {
    aiAnswers('I cannot tell.');
    const { service, row } = harness();
    await service.read(machine, VISIT, handoff([{ body: DONE_NOTE }]));
    expect(row()).toMatchObject({ outcome: WorkOrderDoneOutcome.AI_FAILED, quote: null });
  });

  it('keeps a "Not done" for the sentence it was about, and lets a new sentence count again', async () => {
    const dismissed = {
      inputHash: 'old',
      outcome: WorkOrderDoneOutcome.DONE,
      quote: 'Job is complete.',
      quoteSource: 'NOTE',
      dismissedAt: new Date('2026-12-05T10:00:00.000Z'),
      dismissedById: office.id,
      dismissedQuote: 'Job is complete.',
    };
    aiAnswers('{"done": true, "quote": "Job is complete."}', '{"done": true, "quote": "All work finished today."}');
    const { service, row } = harness({ reading: dismissed });
    await service.read(machine, VISIT, handoff([{ body: DONE_NOTE }, { body: 'Photos added.' }]));
    expect(row()).toMatchObject({ outcome: WorkOrderDoneOutcome.DONE, dismissedQuote: 'Job is complete.' });
    expect(row()!.dismissedAt).toBeInstanceOf(Date);

    await service.read(machine, VISIT, handoff([{ body: DONE_NOTE }, { body: 'All work finished today.' }]));
    expect(row()).toMatchObject({ outcome: WorkOrderDoneOutcome.DONE, quote: 'All work finished today.', dismissedAt: null, dismissedQuote: null });
  });
});

describe('WorkOrderDoneReaderService.dismiss', () => {
  it('puts a work order back, with who said so in the audit log', async () => {
    const { service, row, audits } = harness({
      reading: { id: 'r-1', outcome: WorkOrderDoneOutcome.DONE, quote: 'Job is complete.', quoteSource: 'NOTE', dismissedAt: null, dismissedQuote: null },
    });
    await service.dismiss(office, VISIT);
    expect(row()).toMatchObject({ dismissedById: office.id, dismissedQuote: 'Job is complete.' });
    expect(audits).toEqual([
      expect.objectContaining({
        organizationId: ORGANIZATION,
        actorUserId: office.id,
        action: 'WORK_ORDER_DONE_READING_DISMISSED',
        entityType: 'Inspection',
        entityId: VISIT,
        metadata: { quote: 'Job is complete.', quoteSource: 'NOTE' },
      }),
    ]);
  });

  it('refuses when there is no done reading standing', async () => {
    const { service, audits } = harness({ reading: null });
    await expect(service.dismiss(office, VISIT)).rejects.toMatchObject({ code: 'WORK_ORDER_DONE_READING_GONE' });
    expect(audits).toEqual([]);
  });
});
