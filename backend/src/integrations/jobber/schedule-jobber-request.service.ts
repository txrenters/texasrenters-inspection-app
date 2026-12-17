import { Inject, Injectable } from '@nestjs/common';
import { JobberRecordKind, Prisma, ScheduleJobberJobStatus, UserRole } from '@prisma/client';
import {
  jobberScheduleOf,
  scheduleJobberRequestCreateSchema,
  type ScheduleJobberRequestCreate,
  type ScheduleJobberRequestResult,
} from '@texasrenters/shared';

import type { AuthenticatedUser } from '../../common/auth';
import { ApplicationError } from '../../common/errors';
import { PrismaService } from '../../common/prisma.service';
import { jobberPropertyForNewHome } from './jobber-client-create';
import { jobberUserIdForEmail, linkedJobberProperty } from './jobber.booking';
import { JobberClient } from './jobber.client';
import { getJobberConfig } from './jobber.config';
import { JobberError } from './jobber.errors';
import { REQUEST_CREATE_MUTATION } from './jobber.queries';
import { guardAllows, PERSON_NOT_IN_JOBBER, sendProblem } from './schedule-jobber-job.service';

/** A press of Save still marked as sending after this long died half way: the next press takes it over. */
const SENDING_STALE_MS = 2 * 60_000;
const ASSESSMENT_TIMEZONE = process.env.JOBBER_VISIT_TIMEZONE ?? 'America/Chicago';

export const REQUEST_NOT_LIVE = 'Sending a request to Jobber from here is switched off on this server. Make it in Jobber.';
export const REQUEST_GUARD_NEEDS_PERSON =
  'For now a request can be sent to Jobber from here only for the person the test is for. Assign them, or make it in Jobber.';
export const CLIENT_NOT_KNOWN = "This property's client in Jobber is not known here yet. Make the request in Jobber.";

/**
 * A request made in Jobber from the Schedule's small window (the office,
 * 2026-12-02, of the Request tab: "build this").
 *
 * Jobber's own request, as its calendar makes one: the client and the
 * property this app's building is linked to, a title, and the assessment on
 * the day, Anytime, with the person on it. Under every switch a job from the
 * same window obeys, and the same guard during the first live test.
 *
 * Nothing is made in this app, and nobody is notified by Jobber. The request
 * is read into the copy of Jobber's requests by the mirror in its own time;
 * the Schedule here does not draw assessments, so it is on Jobber's calendar
 * and not on this one.
 *
 * Calls to Jobber a press of Save: one mutation. Not a billed provider.
 */
@Injectable()
export class ScheduleJobberRequestService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(JobberClient) private readonly client: JobberClient,
  ) {}

  async create(user: AuthenticatedUser, body: unknown): Promise<ScheduleJobberRequestResult> {
    if (sendProblem()) throw new ApplicationError(409, 'SCHEDULE_JOBBER_REQUEST_OFF', REQUEST_NOT_LIVE);
    const parsed = scheduleJobberRequestCreateSchema.safeParse(body ?? {});
    if (!parsed.success)
      throw new ApplicationError(
        400,
        'SCHEDULE_JOBBER_REQUEST_INVALID',
        parsed.error.issues[0]?.message ?? 'That is not valid.',
        parsed.error.issues.map((issue) => ({ path: issue.path.join('.'), message: issue.message })),
      );
    const input = parsed.data;
    const organizationId = user.organizationId;

    // Sent already by an earlier press: the same answer, and nothing asked of Jobber.
    const earlier = await this.prisma.scheduleJobberRequest.findFirst({ where: { organizationId, requestKey: input.requestKey } });
    if (earlier?.status === ScheduleJobberJobStatus.SENT && earlier.jobberRequestId) return { jobberRequestId: earlier.jobberRequestId };

    // Everything that can refuse it, before anything is claimed or sent.
    const person = await this.personOf(organizationId, input.technicianId);
    if (!guardAllows(getJobberConfig().scheduleEditsLiveOnly, person))
      throw new ApplicationError(409, 'JOBBER_SCHEDULE_EDITS_GUARDED', REQUEST_GUARD_NEEDS_PERSON);
    if (person && !person.jobberUserId) throw new ApplicationError(422, 'SCHEDULE_JOBBER_REQUEST_PERSON', PERSON_NOT_IN_JOBBER);
    const building = await this.prisma.propertywareBuilding.findFirst({
      where: { id: input.propertywareBuildingId, organizationId },
      select: { id: true },
    });
    if (!building) throw new ApplicationError(404, 'PROPERTY_NOT_FOUND', 'That property is not one of yours.');
    let link = await linkedJobberProperty(this.prisma, organizationId, {
      buildingId: building.id,
      unitId: input.propertywareUnitId,
    });
    // A home Jobber does not have yet (2026-12-17): found there or made there, and linked. A unit is not.
    if (link.status === 'NOT_LINKED' && !input.propertywareUnitId) {
      const made = await jobberPropertyForNewHome(this.prisma, this.client, user, building.id);
      if (made) link = { status: 'LINKED', ...made };
    }
    if (link.status !== 'LINKED')
      throw new ApplicationError(
        422,
        link.status === 'AMBIGUOUS' ? 'JOBBER_PROPERTY_AMBIGUOUS' : 'JOBBER_PROPERTY_NOT_LINKED',
        link.status === 'AMBIGUOUS'
          ? 'This property is linked to more than one Jobber property. Make the request in Jobber.'
          : 'This property is not linked to a property in Jobber yet. Make the request in Jobber, or link it first.',
      );
    const clientId = await this.clientOf(organizationId, link.jobberPropertyId);
    if (!clientId) throw new ApplicationError(422, 'JOBBER_CLIENT_NOT_KNOWN', CLIENT_NOT_KNOWN);
    const title = input.title.trim();

    const row = await this.claim(user, input);
    try {
      const created = await this.client.request<{
        requestCreate: { userErrors?: { message: string; path?: string[] }[]; request?: { id: string } | null };
      }>(organizationId, REQUEST_CREATE_MUTATION, {
        input: {
          clientId,
          propertyId: link.jobberPropertyId,
          ...(title ? { title } : {}),
          assessment: {
            ...(input.instructions.trim() ? { instructions: input.instructions } : {}),
            schedule: {
              // Anytime is the day with no clock time; else the start time and where the length ends.
              ...jobberScheduleOf(input.date, input.startTime, input.durationHours, ASSESSMENT_TIMEZONE),
              // Nobody is notified by Jobber, as for every visit this app books.
              notifyTeam: false,
              ...(person?.jobberUserId ? { teamMemberIdsToAssign: [person.jobberUserId] } : {}),
            },
          },
        },
      });
      const refused = created.requestCreate.userErrors?.[0];
      // Jobber's own sentence about the input (a field, a rule): nothing of ours is echoed in it.
      if (refused) throw new JobberError(`Jobber did not take the request: ${refused.message.slice(0, 200)}`, 'JOBBER_USER_ERROR', 422);
      const requestId = created.requestCreate.request?.id;
      if (!requestId) throw new JobberError('Jobber created no request.', 'JOBBER_REQUEST_NOT_CREATED', 502);

      await this.prisma.$transaction([
        this.prisma.scheduleJobberRequest.update({
          where: { id: row.id },
          data: { status: ScheduleJobberJobStatus.SENT, jobberRequestId: requestId, lastError: null },
        }),
        this.prisma.auditLog.create({
          data: {
            organizationId,
            actorUserId: user.id,
            action: 'SCHEDULE_JOBBER_REQUEST_CREATED',
            entityType: 'JobberRequest',
            entityId: requestId,
            metadata: {
              title,
              date: input.date,
              startTime: input.startTime,
              durationHours: input.startTime === null ? null : input.durationHours,
              technicianId: input.technicianId,
              propertywareBuildingId: building.id,
            },
          },
        }),
      ]);
      return { jobberRequestId: requestId };
    } catch (error) {
      const message = error instanceof ApplicationError ? error.message : 'Jobber could not be reached.';
      await this.prisma.scheduleJobberRequest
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
    if (!person) throw new ApplicationError(400, 'SCHEDULE_JOBBER_REQUEST_PERSON', 'That person is not an active technician here.');
    return { email: person.email, jobberUserId: await jobberUserIdForEmail(this.prisma, organizationId, person.email) };
  }

  /**
   * Whose property it is in Jobber: a request is a client's. From what is
   * already stored -- the link, else the copy of Jobber's properties -- and
   * never asked of Jobber here.
   */
  private async clientOf(organizationId: string, jobberPropertyId: string): Promise<string | null> {
    const link = await this.prisma.jobberPropertyLink.findFirst({
      where: { organizationId, jobberPropertyId, jobberClientId: { not: null } },
      select: { jobberClientId: true },
    });
    if (link?.jobberClientId) return link.jobberClientId;
    const copy = await this.prisma.jobberRecord.findFirst({
      where: { organizationId, kind: JobberRecordKind.PROPERTY, jobberId: jobberPropertyId, clientJobberId: { not: null } },
      select: { clientJobberId: true },
    });
    return copy?.clientJobberId ?? null;
  }

  /**
   * This press of Save, and no other, sends. The unique key lets one row be
   * made; a row that failed, or died half way, is taken over by one press.
   */
  private async claim(user: AuthenticatedUser, input: ScheduleJobberRequestCreate) {
    const where = { organizationId: user.organizationId, requestKey: input.requestKey };
    try {
      return await this.prisma.scheduleJobberRequest.create({
        data: { ...where, request: input as unknown as Prisma.InputJsonValue, requestedById: user.id },
      });
    } catch (error) {
      if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2002') throw error;
    }
    const { count } = await this.prisma.scheduleJobberRequest.updateMany({
      where: {
        ...where,
        OR: [
          { status: ScheduleJobberJobStatus.FAILED },
          { status: ScheduleJobberJobStatus.SENDING, updatedAt: { lt: new Date(Date.now() - SENDING_STALE_MS) } },
        ],
      },
      data: { status: ScheduleJobberJobStatus.SENDING },
    });
    const row = await this.prisma.scheduleJobberRequest.findFirst({ where });
    if (!count || !row)
      throw new ApplicationError(409, 'SCHEDULE_JOBBER_REQUEST_SENDING', 'This request is already being sent to Jobber. Give it a moment.');
    return row;
  }
}
