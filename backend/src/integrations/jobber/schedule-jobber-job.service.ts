import { Inject, Injectable, Logger } from '@nestjs/common';
import { Prisma, ScheduleJobberJobStatus, UserRole, type InspectionType } from '@prisma/client';
import {
  jobberScheduleOf,
  scheduleJobberJobCreateSchema,
  scheduleJobberJobTitle,
  type JobberLineItemCatalog,
  type JobberLineItemOption,
  type ScheduleJobberJobCreate,
  type ScheduleJobberJobResult,
} from '@texasrenters/shared';

import type { AuthenticatedUser } from '../../common/auth';
import { ApplicationError } from '../../common/errors';
import { PrismaService } from '../../common/prisma.service';
import { JobberSyncWorker } from '../../workers/jobber-sync/jobber-sync.worker';
import { jobberPropertyForNewHome } from './jobber-client-create';
import { jobberUserIdForEmail, linkedJobberProperty } from './jobber.booking';
import { JobberClient } from './jobber.client';
import { getJobberConfig } from './jobber.config';
import { JobberError } from './jobber.errors';
import { titleReadAs } from './jobber.visit-type';
import {
  JOB_CREATE_MUTATION,
  PRODUCTS_AND_SERVICES_QUERY,
  TBP_JOB_INVOICING,
  VISIT_CREATE_MUTATION,
} from './jobber.queries';

/** Read Jobber's Products & Services again after this long: at most 144 reads a day an organization. */
const CATALOG_FRESH_MS = 10 * 60_000;
/** A page of them, and the most pages read: a catalog past 300 lines is cut off, not followed forever. */
const CATALOG_PAGE = 100;
const CATALOG_PAGES = 3;
/** A press of Save still marked as sending after this long died half way: the next press takes it over. */
const SENDING_STALE_MS = 2 * 60_000;
const VISIT_TIMEZONE = process.env.JOBBER_VISIT_TIMEZONE ?? 'America/Chicago';

interface JobberUserErrors {
  userErrors?: { message: string; path?: string[] }[];
}
interface CatalogPage {
  productOrServices: {
    nodes: Array<{ id: string; name: string; description?: string | null; defaultUnitCost?: number | null; category?: string | null }>;
    pageInfo?: { hasNextPage?: boolean | null; endCursor?: string | null } | null;
  };
}

export const NOT_LIVE = 'Sending a job to Jobber from here is switched off on this server. Use More Options.';
export const GUARD_NEEDS_PERSON =
  'For now a job can be sent to Jobber from here only for the person the test is for. Assign them, or make it in Jobber.';
export const PERSON_NOT_IN_JOBBER = 'This person has not been on a Jobber visit lately, so they cannot be put on one from here.';

/**
 * Why a job cannot be sent to Jobber now, or null. Every switch the rest of
 * the integration obeys: the Schedule's own (`live`), the sync, and booking --
 * a job here is a booking. Nothing new is switched on by this code existing.
 */
export function sendProblem(config = getJobberConfig()): string | null {
  return config.scheduleEdits === 'live' && config.syncEnabled && config.bookingEnabled ? null : NOT_LIVE;
}

/** The first live test is for the people named (JOBBER_SCHEDULE_EDITS_LIVE_ONLY): a new job must be theirs. */
export function guardAllows(only: readonly string[], person: { jobberUserId: string | null; email: string | null } | null) {
  if (!only.length) return true;
  if (!person) return false;
  const email = person.email?.trim().toLowerCase() ?? null;
  return only.some((entry) => entry === person.jobberUserId || (email !== null && entry.toLowerCase() === email));
}

/**
 * A job made in Jobber from the Schedule's small window (the office,
 * 2026-12-02: "create a job here ... and it should reflect in jobber also").
 *
 * The request itself calls Jobber, where the rest of the console queues: the
 * office is looking at a form and is told at once whether Jobber took the job,
 * and there is no record here to hang a queued task on. So that a press of
 * Save is still one job, it is claimed in a row of its own first --
 * `requestKey` is unique -- and the job's id is written the moment Jobber
 * gives it, before the visit is asked for.
 *
 * Nothing is made in this app by hand. The visit is read back through the
 * sync, which files it as any visit typed into Jobber: an inspection when its
 * title names one, Jobber's own work otherwise. A job the office says is an
 * inspection (2026-12-16) is sent named as that inspection, so the same sync
 * makes it one here before Save answers -- one rule for what is an inspection,
 * not two.
 *
 * Calls to Jobber a press of Save: two mutations and one read of the visit.
 * Not a billed provider; the catalog is read at most once in ten minutes.
 */
@Injectable()
export class ScheduleJobberJobService {
  private readonly logger = new Logger(ScheduleJobberJobService.name);
  private readonly catalogs = new Map<string, { at: number; items: JobberLineItemOption[] }>();

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(JobberClient) private readonly client: JobberClient,
    @Inject(JobberSyncWorker) private readonly sync: JobberSyncWorker,
  ) {}

  /** Jobber's Products & Services, and whether Save can send. An unreadable catalog is an empty one. */
  async catalog(organizationId: string, now = Date.now()): Promise<JobberLineItemCatalog> {
    const reason = sendProblem();
    let items: JobberLineItemOption[] = [];
    try {
      items = await this.lineItems(organizationId, now);
    } catch (error) {
      this.logger.warn(`Jobber's Products & Services could not be read: ${error instanceof Error ? error.message : 'unknown error'}`);
    }
    return { items, canSend: reason === null, reason };
  }

  private async lineItems(organizationId: string, now: number): Promise<JobberLineItemOption[]> {
    const copy = this.catalogs.get(organizationId);
    if (copy && now - copy.at < CATALOG_FRESH_MS) return copy.items;
    const items: JobberLineItemOption[] = [];
    let after: string | null = null;
    for (let page = 0; page < CATALOG_PAGES; page += 1) {
      const data: CatalogPage = await this.client.request<CatalogPage>(organizationId, PRODUCTS_AND_SERVICES_QUERY, {
        first: CATALOG_PAGE,
        after,
      });
      for (const node of data.productOrServices.nodes)
        items.push({
          id: node.id,
          name: node.name,
          description: node.description?.trim() || null,
          unitPrice: typeof node.defaultUnitCost === 'number' ? node.defaultUnitCost : null,
          category: node.category ?? null,
        });
      after = data.productOrServices.pageInfo?.hasNextPage ? (data.productOrServices.pageInfo.endCursor ?? null) : null;
      if (!after) break;
    }
    this.catalogs.set(organizationId, { at: now, items });
    return items;
  }

  async create(user: AuthenticatedUser, body: unknown): Promise<ScheduleJobberJobResult> {
    const off = sendProblem();
    if (off) throw new ApplicationError(409, 'SCHEDULE_JOBBER_JOB_OFF', off);
    const parsed = scheduleJobberJobCreateSchema.safeParse(body ?? {});
    if (!parsed.success)
      throw new ApplicationError(
        400,
        'SCHEDULE_JOBBER_JOB_INVALID',
        parsed.error.issues[0]?.message ?? 'That is not valid.',
        parsed.error.issues.map((issue) => ({ path: issue.path.join('.'), message: issue.message })),
      );
    const input = parsed.data;
    const organizationId = user.organizationId;

    // Sent already by an earlier press: the same answer, and nothing asked of Jobber.
    const earlier = await this.prisma.scheduleJobberJob.findFirst({ where: { organizationId, requestKey: input.requestKey } });
    if (earlier?.status === ScheduleJobberJobStatus.SENT) return this.answer(organizationId, earlier);

    // Everything that can refuse it, before anything is claimed or sent.
    const person = await this.personOf(organizationId, input.technicianId);
    if (!guardAllows(getJobberConfig().scheduleEditsLiveOnly, person))
      throw new ApplicationError(409, 'JOBBER_SCHEDULE_EDITS_GUARDED', GUARD_NEEDS_PERSON);
    if (person && !person.jobberUserId) throw new ApplicationError(422, 'SCHEDULE_JOBBER_JOB_PERSON', PERSON_NOT_IN_JOBBER);
    const building = await this.prisma.propertywareBuilding.findFirst({
      where: { id: input.propertywareBuildingId, organizationId },
      select: { id: true },
    });
    if (!building) throw new ApplicationError(404, 'PROPERTY_NOT_FOUND', 'That property is not one of yours.');
    let link = await linkedJobberProperty(this.prisma, organizationId, {
      buildingId: building.id,
      unitId: input.propertywareUnitId,
    });
    if (link.status === 'AMBIGUOUS')
      throw new ApplicationError(422, 'JOBBER_PROPERTY_AMBIGUOUS', 'This property is linked to more than one Jobber property. Make the job in Jobber.');
    const lines = await this.pricedLines(organizationId, input);
    const named = scheduleJobberJobTitle(input.title, lines.map((line) => line.name));
    /*
     * Said to be an inspection (2026-12-16): the name it is sent with is one the
     * sync reads as that inspection -- the name as typed when it already is, else
     * with the kind's words added. A name that says another kind is refused
     * before Jobber is asked anything: which is meant is the office's to say.
     */
    const kind = input.inspectionType as InspectionType | null;
    const title = kind ? titleReadAs(kind, named, input.instructions) : named;
    if (kind && !title)
      throw new ApplicationError(
        422,
        'SCHEDULE_JOBBER_JOB_KIND_UNCLEAR',
        'The title or the line items name a different kind of inspection than the one chosen. Change the title, or the kind.',
      );

    /*
     * A home Jobber does not have yet (2026-12-17): found there or made there,
     * and linked. Last of all, once nothing else can refuse the job, so a
     * client is not made in Jobber for a job that was never going to be sent.
     * A unit is not: links for a building's other units say nothing about it.
     */
    if (link.status === 'NOT_LINKED' && !input.propertywareUnitId) {
      const made = await jobberPropertyForNewHome(this.prisma, this.client, user, building.id);
      if (made) link = { status: 'LINKED', ...made };
    }
    if (link.status !== 'LINKED')
      throw new ApplicationError(
        422,
        'JOBBER_PROPERTY_NOT_LINKED',
        'This property is not linked to a property in Jobber yet. Make the job in Jobber, or link it first.',
      );

    const row = await this.claim(user, input);
    try {
      let jobId = row.jobberJobId;
      let jobNumber = row.jobberJobNumber;
      if (!jobId) {
        const created = await this.client.request<{
          jobCreate: JobberUserErrors & { job?: { id: string; jobNumber?: number | null } | null };
        }>(organizationId, JOB_CREATE_MUTATION, {
          input: {
            propertyId: link.jobberPropertyId,
            ...(title ? { title } : {}),
            // As the office's own one-off jobs are billed. A price is Jobber's own, never the browser's.
            invoicing: TBP_JOB_INVOICING,
            ...(lines.length
              ? {
                  lineItems: lines.map((line) => ({
                    name: line.name,
                    ...(line.description ? { description: line.description } : {}),
                    quantity: line.quantity,
                    ...(line.unitPrice !== null ? { unitPrice: line.unitPrice } : {}),
                    productOrServiceId: line.id,
                    saveToProductsAndServices: false,
                  })),
                }
              : {}),
          },
        });
        assertNoUserErrors(created.jobCreate);
        jobId = created.jobCreate.job?.id ?? null;
        jobNumber = created.jobCreate.job?.jobNumber ?? null;
        if (!jobId) throw new JobberError('Jobber created no job.', 'JOBBER_JOB_NOT_CREATED', 502);
        // Kept before the visit is asked for: a failure below is finished on the next press, on this job.
        await this.prisma.scheduleJobberJob.update({ where: { id: row.id }, data: { jobberJobId: jobId, jobberJobNumber: jobNumber } });
      }

      const booked = await this.client.request<{
        visitCreate: JobberUserErrors & { createdVisits?: { id: string }[] | null };
      }>(organizationId, VISIT_CREATE_MUTATION, {
        jobId,
        input: {
          visits: [
            {
              ...(title ? { title } : {}),
              ...(input.instructions.trim() ? { instructions: input.instructions } : {}),
              schedule: {
                // Anytime is the day with no clock time; else the start time and where the length ends.
                ...jobberScheduleOf(input.date, input.startTime, input.durationHours, VISIT_TIMEZONE),
                // Nobody is notified by Jobber, as for every visit this app books.
                notifyTeam: false,
                ...(person?.jobberUserId ? { teamMemberIdsToAssign: [person.jobberUserId] } : {}),
              },
            },
          ],
        },
      });
      assertNoUserErrors(booked.visitCreate);
      const visitId = booked.visitCreate.createdVisits?.[0]?.id;
      if (!visitId) throw new JobberError('Jobber created no visit.', 'JOBBER_VISIT_NOT_CREATED', 502);

      const [sent] = await this.prisma.$transaction([
        this.prisma.scheduleJobberJob.update({
          where: { id: row.id },
          data: { status: ScheduleJobberJobStatus.SENT, jobberVisitId: visitId, lastError: null },
        }),
        this.prisma.auditLog.create({
          data: {
            organizationId,
            actorUserId: user.id,
            action: 'SCHEDULE_JOBBER_JOB_CREATED',
            entityType: 'JobberVisit',
            entityId: visitId,
            metadata: {
              jobberJobId: jobId,
              title,
              inspectionType: kind,
              date: input.date,
              startTime: input.startTime,
              durationHours: input.startTime === null ? null : input.durationHours,
              technicianId: input.technicianId,
              propertywareBuildingId: building.id,
              lineItems: lines.map((line) => ({ name: line.name, quantity: line.quantity, unitPrice: line.unitPrice })),
            },
          },
        }),
      ]);
      await this.readBack(organizationId, visitId);
      return this.answer(organizationId, sent);
    } catch (error) {
      const message = error instanceof ApplicationError ? error.message : 'Jobber could not be reached.';
      await this.prisma.scheduleJobberJob
        .update({ where: { id: row.id }, data: { status: ScheduleJobberJobStatus.FAILED, lastError: message.slice(0, 500) } })
        .catch(() => undefined);
      throw error;
    }
  }

  /** The technician here, and who they are in Jobber: by the email on their Jobber user. */
  private async personOf(organizationId: string, technicianId: string | null) {
    if (!technicianId) return null;
    const person = await this.prisma.userProfile.findFirst({
      where: { id: technicianId, isActive: true, memberships: { some: { organizationId, role: UserRole.INSPECTION_TECHNICIAN } } },
      select: { email: true },
    });
    if (!person) throw new ApplicationError(400, 'SCHEDULE_JOBBER_JOB_PERSON', 'That person is not an active technician here.');
    return { email: person.email, jobberUserId: await jobberUserIdForEmail(this.prisma, organizationId, person.email) };
  }

  /** The lines asked for, with Jobber's own name and price. One Jobber no longer has is refused, not guessed. */
  private async pricedLines(organizationId: string, input: ScheduleJobberJobCreate) {
    if (!input.lineItems.length) return [];
    const catalog = new Map((await this.lineItems(organizationId, Date.now())).map((item) => [item.id, item]));
    return input.lineItems.map((line) => {
      const item = catalog.get(line.productOrServiceId);
      if (!item)
        throw new ApplicationError(422, 'SCHEDULE_JOBBER_JOB_LINE', 'A line item chosen is no longer in Jobber. Take it off and choose again.');
      return { ...item, quantity: line.quantity };
    });
  }

  /**
   * This press of Save, and no other, sends. The unique key lets one row be
   * made; a row that failed, or died half way, is taken over by one press.
   */
  private async claim(user: AuthenticatedUser, input: ScheduleJobberJobCreate) {
    const where = { organizationId: user.organizationId, requestKey: input.requestKey };
    try {
      return await this.prisma.scheduleJobberJob.create({
        data: { ...where, request: input as unknown as Prisma.InputJsonValue, requestedById: user.id },
      });
    } catch (error) {
      if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2002') throw error;
    }
    const { count } = await this.prisma.scheduleJobberJob.updateMany({
      where: {
        ...where,
        OR: [
          { status: ScheduleJobberJobStatus.FAILED },
          { status: ScheduleJobberJobStatus.SENDING, updatedAt: { lt: new Date(Date.now() - SENDING_STALE_MS) } },
        ],
      },
      data: { status: ScheduleJobberJobStatus.SENDING },
    });
    const row = await this.prisma.scheduleJobberJob.findFirst({ where });
    if (!count || !row)
      throw new ApplicationError(409, 'SCHEDULE_JOBBER_JOB_SENDING', 'This job is already being sent to Jobber. Give it a moment.');
    return row;
  }

  /**
   * What Save says: Jobber's job, and the inspection its visit became here, if
   * it did (2026-12-16) -- so the window can say it is on the Inspections page,
   * or that it is not one here. One small read of this app's own; an inspection
   * that cannot be read is said as none, never a failed Save: the job is in Jobber.
   */
  private async answer(
    organizationId: string,
    row: { jobberJobId: string | null; jobberVisitId: string | null; jobberJobNumber: number | null },
  ): Promise<ScheduleJobberJobResult> {
    const inspection = row.jobberVisitId
      ? await this.prisma.inspection
          .findFirst({
            where: { organizationId, jobberVisitId: row.jobberVisitId },
            select: { id: true, inspectionType: true },
          })
          .catch(() => null)
      : null;
    return { ...resultOf(row), inspection: inspection ? { id: inspection.id, inspectionType: inspection.inspectionType } : null };
  }

  /** The visit as Jobber has it, through the sync, so it is on the calendar at once. Never a reason to fail: it is in Jobber. */
  private async readBack(organizationId: string, visitId: string) {
    try {
      await this.sync.syncVisit(organizationId, visitId);
    } catch (error) {
      this.logger.warn(`Jobber visit ${visitId} was made but not read back: ${error instanceof Error ? error.message : 'unknown error'}`);
    }
  }
}

function resultOf(row: { jobberJobId: string | null; jobberVisitId: string | null; jobberJobNumber: number | null }): ScheduleJobberJobResult {
  return { jobberJobId: row.jobberJobId!, jobberVisitId: row.jobberVisitId!, jobNumber: row.jobberJobNumber };
}

function assertNoUserErrors(payload: JobberUserErrors | null | undefined) {
  const first = payload?.userErrors?.[0];
  if (!first) return;
  // Jobber's own sentence about the input (a field, a rule): nothing of ours is echoed in it.
  throw new JobberError(`Jobber did not take the job: ${first.message.slice(0, 200)}`, 'JOBBER_USER_ERROR', 422);
}
