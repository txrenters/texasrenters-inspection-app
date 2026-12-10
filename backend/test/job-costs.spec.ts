import { UserRole } from '@texasrenters/shared';

import type { AuthenticatedUser } from '../src/common/auth';
import { JobCostsService, receiptKey, sniffReceipt } from '../src/job-costs/job-costs.service';

/**
 * Time and expenses entered on a Jobber job's page in this app (the office,
 * 2026-12-10). People, jobs and amounts invented; the database and the file
 * storage are stubs.
 */

const ORG = '10000000-0000-4000-8000-000000000001';
const JOB = 'Z2lkOi8vSm9iYmVyL0pvYi8xMjM0NQ==';
const ADA = '20000000-0000-4000-8000-00000000000a';
const OFFICE = '20000000-0000-4000-8000-00000000000f';
const ENTRY = '30000000-0000-4000-8000-000000000001';
const EXPENSE = '40000000-0000-4000-8000-000000000001';

const office: AuthenticatedUser = {
  id: OFFICE,
  authUserId: 'auth-office',
  organizationId: ORG,
  displayName: 'Office Person',
  roles: [UserRole.PROPERTY_ADMIN],
  permissions: ['inspections:read', 'inspections:manage'],
  mustChangePassword: false,
  principalType: 'USER',
};

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0]);
const PDF = Buffer.from('%PDF-1.7\n');

function harness(options: { knownJob?: boolean; people?: string[]; durable?: boolean } = {}) {
  const audits: Record<string, unknown>[] = [];
  const times: Record<string, unknown>[] = [];
  const expenses: Record<string, unknown>[] = [];
  const people = options.people ?? [ADA];
  const display = (id: string) => ({ id, displayName: id === ADA ? 'Ada Lane' : 'Office Person' });
  const timeOut = (row: Record<string, unknown>) => ({ ...row, createdAt: new Date('2026-12-10T15:00:00Z'), person: display(row.personId as string) });
  const expenseOut = (row: Record<string, unknown>) => ({
    receiptFileName: null,
    receiptContentType: null,
    receiptSizeBytes: null,
    ...row,
    createdAt: new Date('2026-12-10T15:00:00Z'),
    reimburseTo: row.reimburseToId ? display(row.reimburseToId as string) : null,
  });
  const prisma: Record<string, unknown> = {
    $queryRaw: jest.fn(async () => (options.knownJob === false ? [] : [{ found: 1 }])),
    userProfile: {
      findFirst: jest.fn(async ({ where }: { where: { id: string } }) => (people.includes(where.id) ? { id: where.id } : null)),
      findMany: jest.fn(async () => people.map(display)),
    },
    jobTimeEntry: {
      create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
        times.push(data);
        return timeOut(data);
      }),
      findFirst: jest.fn(async ({ where }: { where: { id: string } }) => { const row = times.find((entry) => entry.id === where.id); return row ? { ...row } : null; }),
      findMany: jest.fn(async () => times.map(timeOut)),
      update: jest.fn(async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
        const row = times.find((entry) => entry.id === where.id)!;
        Object.assign(row, data);
        return timeOut(row);
      }),
      delete: jest.fn(async ({ where }: { where: { id: string } }) => times.splice(times.findIndex((row) => row.id === where.id), 1)),
    },
    jobExpense: {
      create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
        expenses.push(data);
        return expenseOut(data);
      }),
      findFirst: jest.fn(async ({ where }: { where: { id: string } }) => { const row = expenses.find((entry) => entry.id === where.id); return row ? { ...row } : null; }),
      findMany: jest.fn(async () => expenses.map(expenseOut)),
      update: jest.fn(async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
        const row = expenses.find((entry) => entry.id === where.id)!;
        Object.assign(row, data);
        return expenseOut(row);
      }),
      delete: jest.fn(async ({ where }: { where: { id: string } }) => expenses.splice(expenses.findIndex((row) => row.id === where.id), 1)),
    },
    auditLog: { create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => audits.push(data)) },
    $transaction: jest.fn(async (work: (tx: unknown) => Promise<unknown>): Promise<unknown> => work(prisma)),
  };
  const storage = {
    durable: jest.fn(() => options.durable ?? true),
    put: jest.fn(async () => undefined),
    delete: jest.fn(async () => undefined),
    signedUrl: jest.fn(async () => 'https://files.example/receipt'),
    get: jest.fn(async () => JPEG),
  };
  const service = new JobCostsService(prisma as never, storage as never);
  return { service, prisma, storage, audits, times, expenses };
}

const time = (over: Record<string, unknown> = {}) => ({
  personId: ADA,
  date: '2026-12-10',
  startTime: '09:00',
  endTime: '11:30',
  minutes: 1,
  costPerHourCents: 2500,
  ...over,
});

describe('a time entry', () => {
  it('takes its minutes from the start and end, costs them at the hourly cost, and is audited', async () => {
    const { service, audits } = harness();
    const entry = await service.addTime(office, JOB, time());
    expect(entry).toMatchObject({
      person: { id: ADA, name: 'Ada Lane' },
      date: '2026-12-10',
      startTime: '09:00',
      endTime: '11:30',
      minutes: 150,
      costPerHourCents: 2500,
      totalCostCents: 6250,
    });
    expect(audits).toEqual([expect.objectContaining({ action: 'JOB_TIME_ENTRY_ADDED', entityType: 'JobTimeEntry', actorUserId: OFFICE })]);
  });

  it('takes hours and minutes alone when no times are given', async () => {
    const { service } = harness();
    const entry = await service.addTime(office, JOB, time({ startTime: null, endTime: null, minutes: 45 }));
    expect(entry).toMatchObject({ startTime: null, endTime: null, minutes: 45, totalCostCents: 1875 });
  });

  it('refuses an end before the start, an end with no start, and more than a day', async () => {
    const { service } = harness();
    await expect(service.addTime(office, JOB, time({ endTime: '08:00' }))).rejects.toMatchObject({ code: 'JOB_TIME_ENTRY_INVALID' });
    await expect(service.addTime(office, JOB, time({ startTime: null }))).rejects.toMatchObject({ code: 'JOB_TIME_ENTRY_INVALID' });
    await expect(service.addTime(office, JOB, time({ startTime: null, endTime: null, minutes: 1441 }))).rejects.toMatchObject({ code: 'JOB_TIME_ENTRY_INVALID' });
  });

  it('names only somebody active in this organization', async () => {
    const { service } = harness({ people: [] });
    await expect(service.addTime(office, JOB, time())).rejects.toMatchObject({ code: 'JOB_COST_PERSON_UNKNOWN' });
  });

  it('is only for a job the sync has for this organization', async () => {
    const { service, times } = harness({ knownJob: false });
    await expect(service.addTime(office, JOB, time())).rejects.toMatchObject({ code: 'JOBBER_JOB_NOT_FOUND' });
    expect(times).toEqual([]);
  });

  it('is changed and removed with what it was in the audit log', async () => {
    const { service, audits, times } = harness();
    const entry = await service.addTime(office, JOB, time());
    const changed = await service.changeTime(office, entry.id, time({ endTime: '10:00', costPerHourCents: 3000 }));
    expect(changed).toMatchObject({ minutes: 60, totalCostCents: 3000 });
    await service.removeTime(office, entry.id);
    expect(times).toEqual([]);
    expect(audits.map((audit) => audit.action)).toEqual(['JOB_TIME_ENTRY_ADDED', 'JOB_TIME_ENTRY_CHANGED', 'JOB_TIME_ENTRY_REMOVED']);
    expect(audits[1]).toMatchObject({ metadata: { before: { minutes: 150, costPerHourCents: 2500 }, after: { minutes: 60, costPerHourCents: 3000 } } });
  });

  it('says so when changing one that is gone', async () => {
    const { service } = harness();
    await expect(service.changeTime(office, ENTRY, time())).rejects.toMatchObject({ code: 'JOB_TIME_ENTRY_NOT_FOUND' });
    await expect(service.removeTime(office, ENTRY)).rejects.toMatchObject({ code: 'JOB_TIME_ENTRY_NOT_FOUND' });
  });
});

const expense = (over: Record<string, unknown> = {}) => ({
  date: '2026-12-10',
  itemName: '  Furnace filter  ',
  description: 'Two 20x25',
  totalCents: 4599,
  accountingCode: 'MAT-01',
  reimburseToId: ADA,
  ...over,
});

describe('an expense', () => {
  it('is kept with its words trimmed and who is paid back, and audited', async () => {
    const { service, audits } = harness();
    const item = await service.addExpense(office, JOB, expense());
    expect(item).toMatchObject({
      date: '2026-12-10',
      itemName: 'Furnace filter',
      totalCents: 4599,
      accountingCode: 'MAT-01',
      reimburseTo: { id: ADA, name: 'Ada Lane' },
      receipt: null,
    });
    expect(audits).toEqual([expect.objectContaining({ action: 'JOB_EXPENSE_ADDED', entityType: 'JobExpense' })]);
  });

  it('needs an item name, and pays back nobody when nobody is named', async () => {
    const { service } = harness();
    await expect(service.addExpense(office, JOB, expense({ itemName: '   ' }))).rejects.toMatchObject({ code: 'JOB_EXPENSE_INVALID' });
    expect(await service.addExpense(office, JOB, expense({ reimburseToId: null }))).toMatchObject({ reimburseTo: null });
  });

  it('takes a receipt that is a photo or a PDF, in the private storage under this app’s own ids', async () => {
    const { service, storage, expenses } = harness();
    const item = await service.addExpense(office, JOB, expense());
    const withReceipt = await service.attachReceipt(office, item.id, { originalname: 'receipt.jpg', mimetype: 'image/jpeg', size: JPEG.length, buffer: JPEG });
    expect(withReceipt.receipt).toMatchObject({ contentType: 'image/jpeg', sizeBytes: JPEG.length });
    expect(storage.put).toHaveBeenCalledWith(expect.stringMatching(new RegExp(`^job-receipts/${ORG}/${item.id}/`)), JPEG, 'image/jpeg');

    // A second takes the first one's place, and the first is removed from the storage.
    const firstKey = expenses[0]!.receiptStorageKey;
    await service.attachReceipt(office, item.id, { originalname: 'receipt.pdf', mimetype: 'application/pdf', size: PDF.length, buffer: PDF });
    expect(storage.delete).toHaveBeenCalledWith(firstKey);
  });

  it('refuses a receipt that is not a photo or a PDF, or is too big, and stores nothing', async () => {
    const { service, storage } = harness();
    const item = await service.addExpense(office, JOB, expense());
    const text = Buffer.from('hello');
    await expect(service.attachReceipt(office, item.id, { originalname: 'a.txt', mimetype: 'image/jpeg', size: text.length, buffer: text })).rejects.toMatchObject({ code: 'JOB_RECEIPT_INVALID' });
    await expect(service.attachReceipt(office, item.id, { originalname: 'a.jpg', mimetype: 'image/jpeg', size: 11 * 1024 * 1024, buffer: JPEG })).rejects.toMatchObject({ code: 'JOB_RECEIPT_TOO_BIG' });
    expect(storage.put).not.toHaveBeenCalled();
  });

  it('takes its receipt away with it when removed', async () => {
    const { service, storage, audits } = harness();
    const item = await service.addExpense(office, JOB, expense());
    await service.attachReceipt(office, item.id, { originalname: 'r.pdf', mimetype: 'application/pdf', size: PDF.length, buffer: PDF });
    await service.removeExpense(office, item.id);
    expect(storage.delete).toHaveBeenCalledWith(expect.stringMatching(/^job-receipts\//));
    expect(audits.at(-1)).toMatchObject({ action: 'JOB_EXPENSE_REMOVED' });
  });

  it('says so for one that is gone', async () => {
    const { service } = harness();
    await expect(service.changeExpense(office, EXPENSE, expense())).rejects.toMatchObject({ code: 'JOB_EXPENSE_NOT_FOUND' });
    await expect(service.receiptLink(office, EXPENSE)).rejects.toMatchObject({ code: 'JOB_RECEIPT_NOT_FOUND' });
  });
});

describe('a job’s entries', () => {
  it('are listed with their sums and the people an entry may name', async () => {
    const { service } = harness();
    await service.addTime(office, JOB, time());
    await service.addExpense(office, JOB, expense());
    const costs = await service.list(office, JOB);
    expect(costs).toMatchObject({ jobberJobId: JOB, laborCostCents: 6250, expenseCents: 4599, people: [{ id: ADA, name: 'Ada Lane' }] });
    expect(costs.timeEntries).toHaveLength(1);
    expect(costs.expenses).toHaveLength(1);
  });
});

describe('sniffReceipt', () => {
  it('knows a receipt by its first bytes, not its name', () => {
    expect(sniffReceipt(JPEG)).toBe('image/jpeg');
    expect(sniffReceipt(PDF)).toBe('application/pdf');
    expect(sniffReceipt(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe('image/png');
    expect(sniffReceipt(Buffer.from('....ftypheic....', 'latin1'))).toBe('image/heic');
    expect(sniffReceipt(Buffer.from('<html>'))).toBeNull();
    expect(receiptKey(ORG, EXPENSE, 'f')).toBe(`job-receipts/${ORG}/${EXPENSE}/f`);
  });
});
