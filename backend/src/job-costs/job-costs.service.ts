import { randomUUID } from 'node:crypto';

import { Inject, Injectable, Logger } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type {
  JOB_RECEIPT_TYPES} from '@texasrenters/shared';
import {
  JOB_RECEIPT_MAX_BYTES,
  JOB_TIME_ENTRY_MAX_MINUTES,
  isClockTime,
  minutesBetween,
  timeEntryCostCents,
  type JobCostPerson,
  type JobCosts,
  type JobExpense,
  type JobExpenseInput,
  type JobTimeEntry,
  type JobTimeEntryInput,
} from '@texasrenters/shared';

import { cleanFileName } from '../admin/invoice-records.service';
import { auditActor, type AuthenticatedUser } from '../common/auth';
import { ApplicationError } from '../common/errors';
import { PrismaService } from '../common/prisma.service';
import { PurchasingFileStorageService } from '../common/purchasing-file-storage.service';

/** How long a link to a receipt lasts: long enough to open, too short to pass around. */
const LINK_SECONDS = 300;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const MOST_COST_PER_HOUR_CENTS = 10_000_000;
const MOST_EXPENSE_CENTS = 1_000_000_000;

/** The shape multer hands over. */
export interface UploadedReceipt {
  originalname: string;
  mimetype: string;
  size: number;
  buffer: Buffer;
}

/** `job-receipts/<office>/<expense>/<file>`: this app's own ids, so nothing a person typed reaches a key. */
export const receiptKey = (organizationId: string, expenseId: string, fileId: string) =>
  `job-receipts/${organizationId}/${expenseId}/${fileId}`;

/** What a receipt is by its first bytes: a JPEG, a PNG, a HEIC photo or a PDF. */
export function sniffReceipt(bytes: Buffer): (typeof JOB_RECEIPT_TYPES)[number] | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (bytes.length >= 5 && bytes.subarray(0, 5).toString('latin1') === '%PDF-') return 'application/pdf';
  if (bytes.length >= 12 && bytes.subarray(4, 8).toString('latin1') === 'ftyp') {
    const brand = bytes.subarray(8, 12).toString('latin1');
    if (['heic', 'heix', 'mif1', 'msf1', 'hevc'].includes(brand)) return 'image/heic';
  }
  return null;
}

const dayOf = (date: Date) => date.toISOString().slice(0, 10);
const text = (value: string | null | undefined, most: number) => {
  const trimmed = value?.trim();
  return trimmed ? trimmed.slice(0, most) : null;
};

const TIME_SELECT = {
  id: true,
  workDate: true,
  startTime: true,
  endTime: true,
  minutes: true,
  costPerHourCents: true,
  jobberVisitId: true,
  note: true,
  createdAt: true,
  person: { select: { id: true, displayName: true } },
} as const;

const EXPENSE_SELECT = {
  id: true,
  spentOn: true,
  itemName: true,
  description: true,
  totalCents: true,
  accountingCode: true,
  receiptFileName: true,
  receiptContentType: true,
  receiptSizeBytes: true,
  createdAt: true,
  reimburseTo: { select: { id: true, displayName: true } },
} as const;

type TimeRow = Prisma.JobTimeEntryGetPayload<{ select: typeof TIME_SELECT }>;
type ExpenseRow = Prisma.JobExpenseGetPayload<{ select: typeof EXPENSE_SELECT }>;

const personOf = (person: { id: string; displayName: string | null }): JobCostPerson => ({
  id: person.id,
  name: person.displayName?.trim() || 'Unnamed',
});

function timeEntryOf(row: TimeRow): JobTimeEntry {
  return {
    id: row.id,
    person: personOf(row.person),
    date: dayOf(row.workDate),
    startTime: row.startTime,
    endTime: row.endTime,
    minutes: row.minutes,
    costPerHourCents: row.costPerHourCents,
    totalCostCents: timeEntryCostCents(row.minutes, row.costPerHourCents),
    jobberVisitId: row.jobberVisitId,
    note: row.note,
    createdAt: row.createdAt.toISOString(),
  };
}

function expenseOf(row: ExpenseRow): JobExpense {
  return {
    id: row.id,
    date: dayOf(row.spentOn),
    itemName: row.itemName,
    description: row.description,
    totalCents: row.totalCents,
    accountingCode: row.accountingCode,
    reimburseTo: row.reimburseTo ? personOf(row.reimburseTo) : null,
    receipt:
      row.receiptFileName && row.receiptContentType && row.receiptSizeBytes !== null
        ? { fileName: row.receiptFileName, contentType: row.receiptContentType, sizeBytes: row.receiptSizeBytes }
        : null,
    createdAt: row.createdAt.toISOString(),
  };
}

/**
 * Time and expenses entered on a Jobber job's page in this app (the office,
 * 2026-12-10, with Jobber's job page: "Add Time Entry", "Add Expense", and
 * "the other two here on app in our database, so the visit mirror with
 * jobber").
 *
 * Kept in this app only, beside what Jobber has: nothing here calls Jobber, so
 * nothing is billed; a receipt is one write to the private file storage. A
 * time entry is the job's labor cost, not tracked time: it is not on the
 * Timesheet. Only for a job the sync has a visit of for this organization,
 * as the job's page itself. Every add, change and removal is audited.
 */
@Injectable()
export class JobCostsService {
  private readonly logger = new Logger(JobCostsService.name);

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(PurchasingFileStorageService) private readonly storage: PurchasingFileStorageService,
  ) {}

  async list(user: AuthenticatedUser, jobberJobId: string): Promise<JobCosts> {
    const organizationId = user.organizationId;
    await this.assertJob(organizationId, jobberJobId);
    const [times, expenses, people] = await Promise.all([
      this.prisma.jobTimeEntry.findMany({
        where: { organizationId, jobberJobId },
        orderBy: [{ workDate: 'desc' }, { createdAt: 'desc' }],
        select: TIME_SELECT,
      }),
      this.prisma.jobExpense.findMany({
        where: { organizationId, jobberJobId },
        orderBy: [{ spentOn: 'desc' }, { createdAt: 'desc' }],
        select: EXPENSE_SELECT,
      }),
      this.prisma.userProfile.findMany({
        where: { isActive: true, memberships: { some: { organizationId } } },
        orderBy: { displayName: 'asc' },
        select: { id: true, displayName: true },
      }),
    ]);
    const timeEntries = times.map(timeEntryOf);
    const expenseItems = expenses.map(expenseOf);
    return {
      jobberJobId,
      timeEntries,
      expenses: expenseItems,
      laborCostCents: timeEntries.reduce((sum, entry) => sum + entry.totalCostCents, 0),
      expenseCents: expenseItems.reduce((sum, expense) => sum + expense.totalCents, 0),
      people: people.map(personOf),
    };
  }

  async addTime(user: AuthenticatedUser, jobberJobId: string, input: JobTimeEntryInput): Promise<JobTimeEntry> {
    const organizationId = user.organizationId;
    await this.assertJob(organizationId, jobberJobId);
    const data = await this.timeData(organizationId, input);
    return this.prisma.$transaction(async (tx) => {
      const row = await tx.jobTimeEntry.create({
        data: { id: randomUUID(), organizationId, jobberJobId, createdById: this.personId(user), ...data },
        select: TIME_SELECT,
      });
      await this.audit(tx, user, 'JOB_TIME_ENTRY_ADDED', row.id, { jobberJobId, personId: data.personId, minutes: data.minutes, costPerHourCents: data.costPerHourCents });
      return timeEntryOf(row);
    });
  }

  async changeTime(user: AuthenticatedUser, entryId: string, input: JobTimeEntryInput): Promise<JobTimeEntry> {
    const organizationId = user.organizationId;
    const data = await this.timeData(organizationId, input);
    return this.prisma.$transaction(async (tx) => {
      const before = await tx.jobTimeEntry.findFirst({ where: { id: entryId, organizationId }, select: { jobberJobId: true, personId: true, minutes: true, costPerHourCents: true } });
      if (!before) throw this.timeNotFound();
      const row = await tx.jobTimeEntry.update({ where: { id: entryId }, data, select: TIME_SELECT });
      await this.audit(tx, user, 'JOB_TIME_ENTRY_CHANGED', entryId, { jobberJobId: before.jobberJobId, before, after: { personId: data.personId, minutes: data.minutes, costPerHourCents: data.costPerHourCents } });
      return timeEntryOf(row);
    });
  }

  async removeTime(user: AuthenticatedUser, entryId: string) {
    const organizationId = user.organizationId;
    await this.prisma.$transaction(async (tx) => {
      const before = await tx.jobTimeEntry.findFirst({ where: { id: entryId, organizationId }, select: { jobberJobId: true, personId: true, minutes: true, costPerHourCents: true, workDate: true } });
      if (!before) throw this.timeNotFound();
      await tx.jobTimeEntry.delete({ where: { id: entryId } });
      await this.audit(tx, user, 'JOB_TIME_ENTRY_REMOVED', entryId, { ...before, workDate: dayOf(before.workDate) });
    });
    return { id: entryId, removed: true };
  }

  async addExpense(user: AuthenticatedUser, jobberJobId: string, input: JobExpenseInput): Promise<JobExpense> {
    const organizationId = user.organizationId;
    await this.assertJob(organizationId, jobberJobId);
    const data = await this.expenseData(organizationId, input);
    return this.prisma.$transaction(async (tx) => {
      const row = await tx.jobExpense.create({
        data: { id: randomUUID(), organizationId, jobberJobId, createdById: this.personId(user), ...data },
        select: EXPENSE_SELECT,
      });
      await this.audit(tx, user, 'JOB_EXPENSE_ADDED', row.id, { jobberJobId, itemName: data.itemName, totalCents: data.totalCents });
      return expenseOf(row);
    });
  }

  async changeExpense(user: AuthenticatedUser, expenseId: string, input: JobExpenseInput): Promise<JobExpense> {
    const organizationId = user.organizationId;
    const data = await this.expenseData(organizationId, input);
    return this.prisma.$transaction(async (tx) => {
      const before = await tx.jobExpense.findFirst({ where: { id: expenseId, organizationId }, select: { jobberJobId: true, itemName: true, totalCents: true } });
      if (!before) throw this.expenseNotFound();
      const row = await tx.jobExpense.update({ where: { id: expenseId }, data, select: EXPENSE_SELECT });
      await this.audit(tx, user, 'JOB_EXPENSE_CHANGED', expenseId, { jobberJobId: before.jobberJobId, before, after: { itemName: data.itemName, totalCents: data.totalCents } });
      return expenseOf(row);
    });
  }

  async removeExpense(user: AuthenticatedUser, expenseId: string) {
    const organizationId = user.organizationId;
    const key = await this.prisma.$transaction(async (tx) => {
      const before = await tx.jobExpense.findFirst({ where: { id: expenseId, organizationId }, select: { jobberJobId: true, itemName: true, totalCents: true, receiptStorageKey: true } });
      if (!before) throw this.expenseNotFound();
      await tx.jobExpense.delete({ where: { id: expenseId } });
      await this.audit(tx, user, 'JOB_EXPENSE_REMOVED', expenseId, { jobberJobId: before.jobberJobId, itemName: before.itemName, totalCents: before.totalCents });
      return before.receiptStorageKey;
    });
    if (key) await this.storage.delete(key).catch(() => this.logger.warn({ event: 'job_receipt_not_deleted', expenseId }));
    return { id: expenseId, removed: true };
  }

  /** A receipt for the expense: a photo or a PDF, at most 10 MB. A new one takes the old one's place. */
  async attachReceipt(user: AuthenticatedUser, expenseId: string, file: UploadedReceipt | undefined): Promise<JobExpense> {
    const organizationId = user.organizationId;
    if (!file?.buffer?.length) throw new ApplicationError(422, 'JOB_RECEIPT_INVALID', 'Choose a receipt to add.');
    if (file.size > JOB_RECEIPT_MAX_BYTES || file.buffer.length > JOB_RECEIPT_MAX_BYTES)
      throw new ApplicationError(422, 'JOB_RECEIPT_TOO_BIG', 'A receipt is at most 10 MB.');
    const contentType = sniffReceipt(file.buffer);
    if (!contentType) throw new ApplicationError(422, 'JOB_RECEIPT_INVALID', 'A receipt is a photo (JPG, PNG, HEIC) or a PDF.');
    const expense = await this.prisma.jobExpense.findFirst({ where: { id: expenseId, organizationId }, select: { id: true } });
    if (!expense) throw this.expenseNotFound();
    if (!this.storage.durable()) throw new ApplicationError(503, 'JOB_RECEIPT_STORAGE_NOT_CONFIGURED', 'Private file storage is not configured.');

    const storageKey = receiptKey(organizationId, expenseId, randomUUID());
    const extension = contentType === 'application/pdf' ? 'pdf' : contentType.split('/')[1]!.replace('jpeg', 'jpg');
    const fileName = cleanFileName(file.originalname, contentType, extension);
    await this.storage.put(storageKey, file.buffer, contentType);
    let replaced: string | null = null;
    try {
      const row = await this.prisma.$transaction(async (tx) => {
        const before = await tx.jobExpense.findFirst({ where: { id: expenseId, organizationId }, select: { receiptStorageKey: true } });
        if (!before) throw this.expenseNotFound();
        replaced = before.receiptStorageKey;
        const updated = await tx.jobExpense.update({
          where: { id: expenseId },
          data: { receiptFileName: fileName, receiptContentType: contentType, receiptSizeBytes: file.buffer.length, receiptStorageKey: storageKey },
          select: EXPENSE_SELECT,
        });
        await this.audit(tx, user, 'JOB_EXPENSE_RECEIPT_ADDED', expenseId, { fileName, contentType, sizeBytes: file.buffer.length, replaced: Boolean(replaced) });
        return updated;
      });
      if (replaced) await this.storage.delete(replaced).catch(() => this.logger.warn({ event: 'job_receipt_not_deleted', expenseId }));
      return expenseOf(row);
    } catch (error) {
      // Nothing points at the stored copy now: take it away again.
      await this.storage.delete(storageKey).catch(() => this.logger.warn({ event: 'job_receipt_orphaned', expenseId }));
      throw error;
    }
  }

  /** A link that opens the receipt for five minutes; null where files are kept on the API's own disk. */
  async receiptLink(user: AuthenticatedUser, expenseId: string) {
    const receipt = await this.receiptOf(user, expenseId);
    return { url: await this.storage.signedUrl(receipt.storageKey, LINK_SECONDS, `inline; filename="${receipt.fileName.replace(/"/g, '')}"`) };
  }

  /** The bytes themselves, for where there is no link to give. */
  async receiptContent(user: AuthenticatedUser, expenseId: string) {
    const receipt = await this.receiptOf(user, expenseId);
    return { bytes: await this.storage.get(receipt.storageKey), contentType: receipt.contentType, fileName: receipt.fileName };
  }

  private async receiptOf(user: AuthenticatedUser, expenseId: string) {
    const row = await this.prisma.jobExpense.findFirst({
      where: { id: expenseId, organizationId: user.organizationId },
      select: { receiptStorageKey: true, receiptContentType: true, receiptFileName: true },
    });
    if (!row?.receiptStorageKey || !row.receiptContentType || !row.receiptFileName)
      throw new ApplicationError(404, 'JOB_RECEIPT_NOT_FOUND', 'This expense has no receipt.');
    return { storageKey: row.receiptStorageKey, contentType: row.receiptContentType, fileName: row.receiptFileName };
  }

  /** Only a job the sync has a visit of for this organization, as the job's page itself. */
  private async assertJob(organizationId: string, jobberJobId: string) {
    if (!jobberJobId || jobberJobId.length > 200) throw new ApplicationError(400, 'JOBBER_JOB_ID_REQUIRED', 'Say which job.');
    const known = await this.prisma.$queryRaw<Array<{ found: number }>>`
      SELECT 1 AS found
        FROM "JobberVisitImport" AS visit
       WHERE visit."organizationId" = ${organizationId}::uuid
         AND COALESCE(visit."jobberJobId", visit.payload->'job'->>'id') = ${jobberJobId}
       LIMIT 1
    `;
    if (!known.length) throw new ApplicationError(404, 'JOBBER_JOB_NOT_FOUND', 'That job is not one the sync has from Jobber.');
  }

  /** Somebody active in this organization, or a refusal. */
  private async assertPerson(organizationId: string, personId: string, what: string) {
    const person = await this.prisma.userProfile.findFirst({
      where: { id: personId, isActive: true, memberships: { some: { organizationId } } },
      select: { id: true },
    });
    if (!person) throw new ApplicationError(422, 'JOB_COST_PERSON_UNKNOWN', `Choose ${what} from the list.`);
  }

  private async timeData(organizationId: string, input: JobTimeEntryInput) {
    if (!input || typeof input.personId !== 'string') throw new ApplicationError(422, 'JOB_TIME_ENTRY_INVALID', 'Choose the employee.');
    if (typeof input.date !== 'string' || !DAY.test(input.date) || Number.isNaN(Date.parse(`${input.date}T00:00:00Z`)))
      throw new ApplicationError(422, 'JOB_TIME_ENTRY_INVALID', 'Give the day.');
    const startTime = text(input.startTime, 5);
    const endTime = text(input.endTime, 5);
    if ((startTime && !isClockTime(startTime)) || (endTime && !isClockTime(endTime)) || (endTime && !startTime))
      throw new ApplicationError(422, 'JOB_TIME_ENTRY_INVALID', 'Give the start and end times as hours and minutes.');
    const between = startTime && endTime ? minutesBetween(startTime, endTime) : null;
    if (startTime && endTime && between === null) throw new ApplicationError(422, 'JOB_TIME_ENTRY_INVALID', 'The end time is after the start time.');
    const minutes = between ?? input.minutes;
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > JOB_TIME_ENTRY_MAX_MINUTES)
      throw new ApplicationError(422, 'JOB_TIME_ENTRY_INVALID', 'The time is at least a minute and at most a day.');
    if (!Number.isInteger(input.costPerHourCents) || input.costPerHourCents < 0 || input.costPerHourCents > MOST_COST_PER_HOUR_CENTS)
      throw new ApplicationError(422, 'JOB_TIME_ENTRY_INVALID', 'Give the cost per hour.');
    await this.assertPerson(organizationId, input.personId, 'the employee');
    return {
      personId: input.personId,
      workDate: new Date(`${input.date}T00:00:00.000Z`),
      startTime,
      endTime,
      minutes,
      costPerHourCents: input.costPerHourCents,
      jobberVisitId: text(input.jobberVisitId, 200),
      note: text(input.note, 4000),
    };
  }

  private async expenseData(organizationId: string, input: JobExpenseInput) {
    if (!input || typeof input.date !== 'string' || !DAY.test(input.date) || Number.isNaN(Date.parse(`${input.date}T00:00:00Z`)))
      throw new ApplicationError(422, 'JOB_EXPENSE_INVALID', 'Give the day.');
    const itemName = text(input.itemName, 200);
    if (!itemName) throw new ApplicationError(422, 'JOB_EXPENSE_INVALID', 'Give the item name.');
    if (!Number.isInteger(input.totalCents) || input.totalCents < 0 || input.totalCents > MOST_EXPENSE_CENTS)
      throw new ApplicationError(422, 'JOB_EXPENSE_INVALID', 'Give the total.');
    const reimburseToId = input.reimburseToId || null;
    if (reimburseToId) await this.assertPerson(organizationId, reimburseToId, 'who is paid back');
    return {
      spentOn: new Date(`${input.date}T00:00:00.000Z`),
      itemName,
      description: text(input.description, 4000),
      totalCents: input.totalCents,
      accountingCode: text(input.accountingCode, 100),
      reimburseToId,
    };
  }

  /** The person who acted, when it was a person. */
  private personId(user: AuthenticatedUser) {
    return user.principalType === 'API_KEY' ? null : user.id;
  }

  private timeNotFound() {
    return new ApplicationError(404, 'JOB_TIME_ENTRY_NOT_FOUND', 'That time entry is not there any more.');
  }

  private expenseNotFound() {
    return new ApplicationError(404, 'JOB_EXPENSE_NOT_FOUND', 'That expense is not there any more.');
  }

  private audit(db: Pick<PrismaService, 'auditLog'>, user: AuthenticatedUser, action: string, entityId: string, metadata: Record<string, unknown>) {
    return db.auditLog.create({
      data: {
        organizationId: user.organizationId,
        ...auditActor(user),
        action,
        entityType: action.startsWith('JOB_TIME') ? 'JobTimeEntry' : 'JobExpense',
        entityId,
        metadata: metadata as Prisma.InputJsonValue,
      },
    });
  }
}
