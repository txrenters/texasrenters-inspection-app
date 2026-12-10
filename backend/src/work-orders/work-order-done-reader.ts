import { createHash } from 'node:crypto';

import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
  InspectionSource,
  WorkOrderDoneOutcome,
  WorkOrderImportStatus,
} from '@prisma/client';
import { z } from 'zod';

import { AiProviderSettingsService } from '../admin/ai-provider-settings.service';
import { auditActor, type AuthenticatedUser } from '../common/auth';
import { ceilingFrom, DailyAllowance, spendFrom } from '../common/daily-allowance';
import { ApplicationError } from '../common/errors';
import { UPCOMING_INSPECTION_STATUSES } from '../common/inspection-done';
import { PrismaService } from '../common/prisma.service';
import { withTenant } from '../database/tenant-context';
import { askAi, jsonIn } from '../technician/ai-text';
import { workOrderHandoffSchema, type WorkOrderHandoff } from './work-order-handoff.schema';

/**
 * Whether a waiting work order's notes or messages say the work was done (the
 * office, 2026-12-10, with work order 44871: a vendor's note of Dec 2 ends
 * "Job is complete.", and the maintenance app still has it "Open /
 * Scheduled", so it waited in Unscheduled with a technician suggested for it.
 * "most of the update in job or work order runs in message and notes").
 *
 * The AI reads the newest notes and the maintenance app's summary of the
 * messages, and answers done or not, with the sentence it relied on. That
 * sentence has to be in the text, word for word, or the answer is thrown
 * away; where it was found, and that note's date, are worked out here, not
 * taken from the AI.
 *
 * A DONE reading leaves the work order out of Unscheduled and the matcher's
 * suggestions, and lists it under "Finished, not done in Jobber"
 * (`work-order-finished.ts`). It changes nothing in Jobber or the maintenance
 * app. Somebody can say "Not done" (`dismiss`): that holds for the sentence
 * they set aside, and a new one saying it is done counts again.
 *
 * Billed calls: at most one short reading per hand-off that brings new notes
 * or a new messages summary. A re-send with the same text reuses the reading
 * (`inputHash`); a work order with neither notes nor summary is not read; and
 * every reading counts against a daily ceiling
 * (`WORK_ORDER_DONE_DAILY_CEILING`, 300). Nothing on a page asks for one: the
 * lists read the stored answer.
 */

export const DONE_PROMPT_VERSION = 'work-order-done-v1';
export const DAILY_DONE_READINGS = 300;
/** How many waiting work orders one "Read notes" press reads, at most. */
export const DONE_CHECK_LIMIT = 100;
const NOTES_READ = 10;

const answerSchema = z.object({
  done: z.boolean(),
  quote: z.string().max(600).default(''),
});

export type DoneReading =
  | { done: false }
  | { done: true; quote: string; source: 'NOTE' | 'MESSAGES'; saidOn: Date | null };

/** The notes, newest first: the order they arrive in is oldest first. */
const newestNotes = (handoff: WorkOrderHandoff) => [...(handoff.notes ?? [])].reverse().slice(0, NOTES_READ);

const noteText = (note: { subject?: string | null; body: string }) =>
  [note.subject, note.body].filter(Boolean).join(' - ');

const dayOf = (value: string | null | undefined) => (value ? value.slice(0, 10) : 'no date');

function dateOf(value: string | null | undefined): Date | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** Spaces, capitals and curly quotes do not make two copies of a sentence different. */
const plain = (text: string) =>
  text
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();

/** What the AI reads. No tenant names, phones or emails. Empty when there is nothing to read. */
export function doneText(handoff: WorkOrderHandoff): string {
  const notes = newestNotes(handoff);
  const summary = handoff.messages_summary;
  if (!notes.length && !summary) return '';
  const wo = handoff.work_order;
  const status = [wo.status, wo.service_status].filter(Boolean).join(' / ');
  return [
    status ? `Status: ${status}` : null,
    wo.description?.trim() ? `Work asked for: ${wo.description.trim().slice(0, 600)}` : null,
    ...notes.map((note) => `Note (${dayOf(note.date)}): ${noteText(note).slice(0, 800)}`),
    summary ? `Messages summary (${dayOf(summary.read_at)}): ${summary.summary}` : null,
  ]
    .filter((line): line is string => Boolean(line))
    .join('\n')
    .slice(0, 8000);
}

export function donePrompt(text: string): string {
  return [
    'You read the notes and the messages summary of a property maintenance work order, newest first,',
    'and say whether the work it asks for has been reported DONE.',
    '',
    'Rules:',
    '- Go by the most recent word on the work. "Job is complete" followed by a newer "tenant says still no heat" is NOT done.',
    '- Done means a vendor, technician, the office or the tenant says the repair or service was carried out and the problem is fixed.',
    '- NOT done: only scheduled, an estimate or a quote, parts ordered, a visit with work still to do, "will complete", a partial repair, or a problem that came back.',
    '- "quote": when done, copy the one sentence that says so, exactly as written, character for character. Empty when not done.',
    '- When unsure, answer not done.',
    'Answer with JSON only: {"done": true, "quote": "..."} or {"done": false, "quote": ""}',
    '',
    'Work order:',
    text,
  ].join('\n');
}

/**
 * The AI's answer, kept only when it is the answer asked for and a done
 * reading's sentence is in the notes or the summary. Null otherwise.
 */
export function parseDoneReading(answer: string, handoff: WorkOrderHandoff): DoneReading | null {
  let raw: unknown;
  try {
    raw = JSON.parse(jsonIn(answer, '{'));
  } catch {
    return null;
  }
  const parsed = answerSchema.safeParse(raw);
  if (!parsed.success) return null;
  if (!parsed.data.done) return { done: false };

  const quote = parsed.data.quote.trim();
  if (plain(quote).length < 6) return null;
  const wanted = plain(quote);
  const note = newestNotes(handoff).find((entry) => plain(noteText(entry)).includes(wanted));
  if (note) return { done: true, quote, source: 'NOTE', saidOn: dateOf(note.date) };
  const summary = handoff.messages_summary;
  if (summary && plain(summary.summary).includes(wanted))
    return { done: true, quote, source: 'MESSAGES', saidOn: dateOf(summary.read_at) };
  return null;
}

type Outcome = { outcome: WorkOrderDoneOutcome; reading?: Extract<DoneReading, { done: true }> };

@Injectable()
export class WorkOrderDoneReaderService {
  private readonly logger = new Logger(WorkOrderDoneReaderService.name);
  private readonly readingsToday = new DailyAllowance(
    'work-order-done',
    ceilingFrom('WORK_ORDER_DONE_DAILY_CEILING', DAILY_DONE_READINGS),
  );

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Optional()
    @Inject(AiProviderSettingsService)
    private readonly aiSettings?: AiProviderSettingsService,
  ) {}

  /** Started after the hand-off is answered; never throws. */
  runInBackground(actor: AuthenticatedUser, inspectionId: string, handoff: WorkOrderHandoff) {
    void withTenant(actor.organizationId, () => this.read(actor, inspectionId, handoff)).catch((error: unknown) =>
      this.logger.error(
        `Work order done reading failed for ${inspectionId}`,
        error instanceof Error ? error.stack : String(error),
      ),
    );
  }

  async read(actor: AuthenticatedUser, inspectionId: string, handoff: WorkOrderHandoff) {
    const organizationId = actor.organizationId;
    const inspection = await this.prisma.inspection.findFirst({
      where: { id: inspectionId, organizationId },
      select: {
        status: true,
        workOrderDoneReading: { select: { inputHash: true, outcome: true, dismissedAt: true, dismissedQuote: true } },
      },
    });
    // Only work still waiting: a visit done or cancelled needs no reading, and costs nothing.
    if (!inspection || !UPCOMING_INSPECTION_STATUSES.includes(inspection.status)) return null;

    const text = doneText(handoff);
    const inputHash = createHash('sha256').update(DONE_PROMPT_VERSION).update('\n').update(text).digest('hex');
    const stored = inspection.workOrderDoneReading;
    if (
      stored?.inputHash === inputHash &&
      (stored.outcome === WorkOrderDoneOutcome.DONE || stored.outcome === WorkOrderDoneOutcome.NOT_DONE)
    )
      return stored;

    const found: Outcome = text ? await this.ask(organizationId, inspectionId, text, handoff) : { outcome: WorkOrderDoneOutcome.NOT_DONE };
    // A "Not done" holds while the reading rests on the sentence it set aside.
    const keepDismissal =
      Boolean(stored?.dismissedAt) && found.reading !== undefined && plain(found.reading.quote) === plain(stored?.dismissedQuote ?? '');
    const data = {
      inputHash,
      promptVersion: DONE_PROMPT_VERSION,
      outcome: found.outcome,
      quote: found.reading?.quote ?? null,
      quoteSource: found.reading?.source ?? null,
      saidOn: found.reading?.saidOn ?? null,
      ...(keepDismissal ? {} : { dismissedAt: null, dismissedById: null, dismissedQuote: null }),
    };
    return this.prisma.workOrderDoneReading.upsert({
      where: { inspectionId },
      create: { organizationId, inspectionId, ...data },
      update: data,
    });
  }

  /**
   * Reads the work orders already waiting: still to come, nobody on them,
   * from the maintenance app. For those whose last hand-off came before this
   * reader existed. At most `DONE_CHECK_LIMIT` a press, one at a time, under
   * the same daily ceiling; one already read with the same text is not read
   * again, so pressing twice costs nothing the second time.
   */
  async readWaiting(actor: AuthenticatedUser) {
    const visits = await this.prisma.inspection.findMany({
      where: {
        organizationId: actor.organizationId,
        source: InspectionSource.WORK_ORDER,
        status: { in: UPCOMING_INSPECTION_STATUSES },
        assignments: { none: { isCurrent: true } },
      },
      orderBy: { scheduledAt: 'asc' },
      take: DONE_CHECK_LIMIT,
      select: {
        id: true,
        workOrderImports: {
          where: { status: WorkOrderImportStatus.PROCESSED },
          orderBy: { lastReceivedAt: 'desc' },
          take: 1,
          select: { payload: true },
        },
      },
    });
    let done = 0;
    for (const visit of visits) {
      const parsed = workOrderHandoffSchema.safeParse(visit.workOrderImports[0]?.payload);
      if (!parsed.success) continue;
      const row = await this.read(actor, visit.id, parsed.data);
      if (row?.outcome === WorkOrderDoneOutcome.DONE && !row.dismissedAt) done += 1;
    }
    return { checked: visits.length, done };
  }

  /** "Not done": the work order goes back to waiting, and the audit log says who said so. */
  async dismiss(actor: AuthenticatedUser, inspectionId: string) {
    const organizationId = actor.organizationId;
    return this.prisma.$transaction(async (tx) => {
      const reading = await tx.workOrderDoneReading.findFirst({
        where: { inspectionId, organizationId, outcome: WorkOrderDoneOutcome.DONE, dismissedAt: null },
        select: { id: true, quote: true, quoteSource: true },
      });
      if (!reading)
        throw new ApplicationError(
          409,
          'WORK_ORDER_DONE_READING_GONE',
          'Nothing says this work order is done any more; it is already waiting.',
        );
      await tx.workOrderDoneReading.update({
        where: { id: reading.id },
        data: {
          dismissedAt: new Date(),
          dismissedById: actor.principalType === 'API_KEY' ? null : actor.id,
          dismissedQuote: reading.quote,
        },
      });
      await tx.auditLog.create({
        data: {
          organizationId,
          ...auditActor(actor),
          action: 'WORK_ORDER_DONE_READING_DISMISSED',
          entityType: 'Inspection',
          entityId: inspectionId,
          metadata: { quote: reading.quote, quoteSource: reading.quoteSource },
        },
      });
      return { inspectionId, waiting: true };
    });
  }

  private async ask(organizationId: string, inspectionId: string, text: string, handoff: WorkOrderHandoff): Promise<Outcome> {
    if (!this.aiSettings) return { outcome: WorkOrderDoneOutcome.AI_FAILED };
    if (!spendFrom(1, [this.readingsToday], this.logger)) return { outcome: WorkOrderDoneOutcome.DAILY_LIMIT };
    try {
      const configuration = await this.aiSettings.resolve(organizationId);
      const { text: answer, usage } = await askAi(configuration, donePrompt(text), {
        maxTokens: 300,
        timeoutMs: 45_000,
        failureCode: 'AI_WORK_ORDER_DONE_FAILED',
        onRejected: (status, message) => this.logger.warn(`Work order done reading rejected (HTTP ${status}): ${message}`),
      });
      await this.aiSettings
        .recordUsage(organizationId, configuration, 'WORK_ORDER_DONE_READING', usage, inspectionId)
        .catch(() => undefined);
      const reading = parseDoneReading(answer, handoff);
      if (!reading) return { outcome: WorkOrderDoneOutcome.AI_FAILED };
      return reading.done ? { outcome: WorkOrderDoneOutcome.DONE, reading } : { outcome: WorkOrderDoneOutcome.NOT_DONE };
    } catch (error) {
      this.logger.warn(
        `Work order done reading skipped for ${inspectionId}: ${error instanceof Error ? error.message : 'unknown error'}`,
      );
      return { outcome: WorkOrderDoneOutcome.AI_FAILED };
    }
  }
}
