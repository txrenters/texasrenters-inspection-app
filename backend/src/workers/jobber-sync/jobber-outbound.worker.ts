import { randomBytes } from 'node:crypto';

import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  isTbpZone,
  tenancyZoneLabel,
  titleForInspectionType,
  zoneNumberOf,
  type VisitServicesReport,
} from '@texasrenters/shared';
import {
  InspectionAreaCompletionStatus,
  InspectionSource,
  InspectionStatus,
  InspectionType,
  JobberOutboundKind,
  JobberOutboundStatus,
  JobberVisitImportStatus,
  TbpStopStatus,
  WorkOrderImportStatus,
  Prisma,
} from '@prisma/client';

import { businessClockTime, businessDate } from '../../common/business-day';
import { DONE_INSPECTION_STATUSES } from '../../common/inspection-done';
import { PrismaService } from '../../common/prisma.service';
import { JobberClient } from '../../integrations/jobber/jobber.client';
import { jobberUserIdForEmail, linkedJobberProperty } from '../../integrations/jobber/jobber.booking';
import { getJobberConfig } from '../../integrations/jobber/jobber.config';
import { CREATE_OUTCOME_UNCLEAR, createOnce, type MadeKind } from '../../integrations/jobber/jobber-create-once';
import { JobberError } from '../../integrations/jobber/jobber.errors';
import { JOB_TITLE_QUERY, jobEditMutation } from '../../integrations/jobber/jobber.job-title';
import { VISIT_EDIT_KINDS } from '../../integrations/jobber/jobber.outbound';
import { guardAllows } from '../../integrations/jobber/schedule-jobber-job.service';
import {
  WORK_ORDER_GUARDED,
  WORK_ORDER_JOB_VISITS_QUERY,
  visitForWorkOrder,
  workOrderJobTitle,
  workOrderSendOff,
  type JobVisitNode,
} from '../../integrations/jobber/work-order-visit-push';
import { rescheduleDismissedNote, rescheduleRequestedNote } from '../../integrations/jobber/jobber.reschedule-note';
import { jobberServicesNote } from '../../integrations/jobber/jobber.services-note';
import { settleRescheduleRequests } from '../../common/reschedule-requests';
import {
  JOB_CLOSE_MUTATION,
  JOB_CREATE_MUTATION,
  JOB_NOTE_CREATE_MUTATION,
  JOB_VISITS_QUERY,
  TBP_JOB_INVOICING,
  VISIT_COMPLETE_MUTATION,
  VISIT_CREATE_MUTATION,
  VISIT_DELETE_MUTATION,
  VISIT_EDIT_ASSIGNED_USERS_MUTATION,
  VISIT_EDIT_MUTATION,
  VISIT_EDIT_SCHEDULE_MUTATION,
} from '../../integrations/jobber/jobber.queries';

/** How many failures before a task stops retrying and waits for a person. */
const MAX_ATTEMPTS = 6;

/** Share links pushed to Jobber live as long as the ones the office emails. */
const SHARE_LIFETIME_DAYS = 30;

const BATCH_SIZE = 25;

/** Failures a retry cannot fix, abandoned at once rather than after six tries. */
const PERMANENT_FAILURES = new Set([
  'JOBBER_BOOKING_CANCELLED',
  // Jobber may have made it and cannot say which, or whether: a person looks, nothing is sent again.
  CREATE_OUTCOME_UNCLEAR,
  'JOBBER_EDIT_INSPECTION_MISSING',
  // Jobber's schema has no rename of a job this app can send: asking again changes nothing.
  'JOBBER_JOB_EDIT_UNAVAILABLE',
  'JOBBER_NOTE_UNSENDABLE',
  // The live test names who may be sent; a retry would be refused the same.
  'JOBBER_SCHEDULE_EDITS_GUARDED',
  'JOBBER_WORK_ORDER_JOB_GONE',
  'JOBBER_WORK_ORDER_NO_JOB',
  'JOBBER_TBP_ZONE_NOT_IN_PACKAGE',
]);

/** A booking's refusal for want of a Jobber property: the one a link, made later, answers. */
const PROPERTY_NOT_LINKED = 'This property is not linked to a Jobber property.';

/**
 * A completion whose visit booked a second job that is not in yet
 * (2026-10-13: an HVAC and an occupied inspection on one visit). Not a
 * failure: completing the visit would close it in Jobber with half the work
 * still to do, so the task waits -- uncounted -- and is tried again later.
 */
class CompanionStillOpenError extends Error {}

/** How long a completion waits before asking again whether its companion is in. */
const COMPANION_WAIT_MS = 15 * 60_000;

/**
 * The timezone a booked visit's day is expressed in.
 *
 * Required by Jobber and not optional in `LocalDateTimeAttributes`. Texas is
 * one zone, so a constant is honest here -- and hardcoding the office rather
 * than reading the server’s clock is what stops a container in another region
 * booking every visit a day out.
 */
const VISIT_TIMEZONE = process.env.JOBBER_VISIT_TIMEZONE ?? 'America/Chicago';

/**
 * `Zone 1 - Q4 2026 Tenant Benefit Package`, as the office writes a job.
 *
 * The stop holds the zone as the tenant report does ("4", "Not Set"), so it is
 * labelled by the same rule as the stop's visit title.
 */
function jobTitle(zone: string | null, year: number, quarter: number): string {
  return [tenancyZoneLabel(zone), `Q${quarter} ${year} Tenant Benefit Package`].filter(Boolean).join(' - ');
}

interface JobberUserErrors {
  userErrors?: { message: string; path?: string[] }[];
}

export interface JobberOutboundResult {
  processed: number;
  sent: number;
  failed: number;
  abandoned: number;
}

/**
 * Sends Jobber the half of the sync that flows outward.
 *
 * Deliberately narrow: a completed visit, and optionally a link to the report.
 * The ownership split this integration runs on gives Jobber the schedule and
 * gives this app everything from the technician arriving onward, so pushing
 * status detail back would create a second writer for fields Jobber does not
 * own — which is how two-way syncs start disagreeing with themselves.
 */
@Injectable()
export class JobberOutboundWorker {
  private readonly logger = new Logger(JobberOutboundWorker.name);
  private readonly config = getJobberConfig();

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(JobberClient) private readonly client: JobberClient,
  ) {}

  /** Drains what is due for one organization. */
  async run(organizationId: string): Promise<JobberOutboundResult> {
    const result: JobberOutboundResult = { processed: 0, sent: 0, failed: 0, abandoned: 0 };
    const due = await this.prisma.jobberOutboundTask.findMany({
      where: {
        organizationId,
        status: { in: [JobberOutboundStatus.PENDING, JobberOutboundStatus.FAILED] },
        nextAttemptAt: { lte: new Date() },
        kind: { notIn: this.switchedOffKinds() },
      },
      orderBy: { nextAttemptAt: 'asc' },
      take: BATCH_SIZE,
    });

    for (const task of due) {
      result.processed += 1;
      try {
        await this.send(organizationId, task);
        const marked = await this.mark(task, {
          status: JobberOutboundStatus.SENT,
          sentAt: new Date(),
          attempts: task.attempts + 1,
          lastError: null,
          // Everything it made is kept by now: nothing is left to look for.
          jobCreateUnansweredAt: null,
          visitCreateUnansweredAt: null,
        });
        if (this.took(marked)) await this.settleRequests(task, { sent: true });
        result.sent += 1;
      } catch (error) {
        if (error instanceof CompanionStillOpenError) {
          await this.mark(task, {
            status: JobberOutboundStatus.PENDING,
            attempts: task.attempts,
            lastError: error.message,
            nextAttemptAt: new Date(Date.now() + COMPANION_WAIT_MS),
          });
          continue;
        }
        const attempts = task.attempts + 1;
        const message =
          error instanceof JobberError ? error.message : 'The Jobber update could not be sent.';
        const abandoned =
          attempts >= MAX_ATTEMPTS || (error instanceof JobberError && PERMANENT_FAILURES.has(error.code));
        const marked = await this.mark(task, {
          status: abandoned ? JobberOutboundStatus.ABANDONED : JobberOutboundStatus.FAILED,
          attempts,
          lastError: message,
          // Exponential, capped at an hour: a Jobber outage should not become
          // a retry storm against a rate limiter shared with the pull.
          nextAttemptAt: new Date(Date.now() + Math.min(2 ** attempts, 60) * 60_000),
        });
        if (abandoned && this.took(marked)) await this.settleRequests(task, { sent: false, error: message });
        if (abandoned) result.abandoned += 1;
        else result.failed += 1;
        this.logger.warn(`Jobber push for inspection ${task.inspectionId} failed: ${message}`);
      }
    }
    await this.rearmRefusedBookings(organizationId);
    return result;
  }

  /**
   * Bookings refused for want of a Jobber property, queued again once there is one.
   *
   * Six refusals abandon a task, and nothing re-armed one: six Q4 visits on
   * 7 October gave up at 02:40 on 21 September, eleven hours before their
   * links appeared, and were never booked (2026-10-16). Linking a property by
   * hand on the Jobber page did not send its visits either. Now the next run
   * books them.
   *
   * Only a visit still to come, or one with no day: a day already gone is not
   * booked into Jobber's past, and is the office's to move or unschedule.
   *
   * Never a plan stop in a zone the package does not cover. The first run
   * queued one again: a zone-5 visit with no day, refused since before zone 5
   * left the package, which its new property match made bookable. Its booking
   * is refused for the zone now, and a refusal from before is left as it is.
   *
   * Never in the way of the queue: a failure here is logged, and what was due
   * has already been sent.
   */
  private async rearmRefusedBookings(organizationId: string) {
    try {
      const today = new Date(`${businessDate()}T00:00:00.000Z`);
      const refused = await this.prisma.jobberOutboundTask.findMany({
        where: {
          organizationId,
          status: JobberOutboundStatus.ABANDONED,
          lastError: PROPERTY_NOT_LINKED,
          OR: [
            {
              kind: { in: [JobberOutboundKind.TBP_VISIT_CREATE, JobberOutboundKind.VISIT_CREATE] },
              inspection: { status: InspectionStatus.SCHEDULED, jobberVisitId: null, scheduledAt: { gte: today } },
            },
            {
              kind: JobberOutboundKind.TBP_JOB_UNSCHEDULED,
              tbpStop: { status: TbpStopStatus.UNSCHEDULED, inspectionId: null },
            },
          ],
        },
        select: {
          id: true,
          kind: true,
          inspection: {
            select: {
              propertywareBuildingId: true,
              propertywareUnitId: true,
              tbpPlanStop: { select: { propertywareBuildingId: true, propertywareUnitId: true, zone: true } },
            },
          },
          tbpStop: { select: { propertywareBuildingId: true, propertywareUnitId: true, zone: true } },
        },
      });

      let rearmed = 0;
      for (const task of refused) {
        // Where the booking itself looks: a benefit-package visit books at its plan stop's property.
        const stop =
          task.tbpStop ?? (task.kind === JobberOutboundKind.TBP_VISIT_CREATE ? task.inspection?.tbpPlanStop : null);
        const place = stop ?? (task.kind === JobberOutboundKind.VISIT_CREATE ? task.inspection : null);
        if (!place?.propertywareBuildingId) continue;
        if (stop && !isTbpZone(stop.zone)) continue;
        const link = await linkedJobberProperty(this.prisma, organizationId, {
          buildingId: place.propertywareBuildingId,
          unitId: place.propertywareUnitId,
        });
        if (link.status !== 'LINKED') continue;
        const { count } = await this.prisma.jobberOutboundTask.updateMany({
          where: { id: task.id, status: JobberOutboundStatus.ABANDONED, lastError: PROPERTY_NOT_LINKED },
          data: { status: JobberOutboundStatus.PENDING, attempts: 0, lastError: null, nextAttemptAt: new Date() },
        });
        rearmed += count;
      }
      if (rearmed) this.logger.log(`Queued ${rearmed} Jobber booking(s) again: their property can be booked now.`);
    } catch (error) {
      this.logger.warn(
        `Could not look for refused Jobber bookings to queue again: ${error instanceof Error ? error.message : error}`,
      );
    }
  }

  /**
   * Records how an attempt went.
   *
   * A console edit can be re-armed by the office while it is being sent: a
   * second edit resets it to pending so the newer state goes next. So an edit
   * is marked only while it is still the attempt that was read -- otherwise
   * this would mark the newer edit sent without ever sending it. The other
   * kinds are never re-armed, and are marked as they always were.
   *
   * A task taken back while the run was on its way to it -- its visit unpublished
   * or unscheduled in the console -- has no row left to mark. That is nobody's
   * failure, and thrown from here it would stop everything queued behind it.
   */
  private async mark(
    task: { id: string; kind: JobberOutboundKind; attempts: number; nextAttemptAt: Date },
    data: Prisma.JobberOutboundTaskUpdateManyMutationInput,
  ) {
    if (!(VISIT_EDIT_KINDS as readonly JobberOutboundKind[]).includes(task.kind))
      try {
        return await this.prisma.jobberOutboundTask.update({ where: { id: task.id }, data });
      } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025') return { count: 0 };
        throw error;
      }
    return this.prisma.jobberOutboundTask.updateMany({
      where: { id: task.id, attempts: task.attempts, nextAttemptAt: task.nextAttemptAt },
      data,
    });
  }

  /** Whether a mark landed: a re-armed console edit is not this attempt's to mark. */
  private took(marked: { count: number } | object) {
    return !('count' in marked) || marked.count > 0;
  }

  /**
   * The reschedule requests this push answered, now that Jobber has answered
   * it: a move or a booking-again taken is DONE, one refused for good goes
   * back to the office with Jobber's reason. Never in the way of the queue --
   * the push is already marked, and a request left waiting is shown as such.
   */
  private async settleRequests(
    task: { organizationId: string; inspectionId: string | null; kind: JobberOutboundKind },
    answer: { sent: true } | { sent: false; error: string },
  ) {
    try {
      await settleRescheduleRequests(this.prisma, task, answer);
    } catch (error) {
      this.logger.warn(
        `Could not settle the reschedule requests for inspection ${task.inspectionId}: ${
          error instanceof Error ? error.message : error
        }`,
      );
    }
  }

  /**
   * The kinds whose switch is off, left waiting rather than attempted.
   *
   * Attempting them failed every time, and six failures abandon a task: a
   * quarter published while booking was off gave up on its visits about two
   * hours later, instead of waiting for the switch as its comment promised.
   */
  private switchedOffKinds(): JobberOutboundKind[] {
    return [
      ...(this.config.tbpBookingEnabled
        ? []
        : [JobberOutboundKind.TBP_VISIT_CREATE, JobberOutboundKind.TBP_JOB_UNSCHEDULED]),
      ...(this.config.bookingEnabled ? [] : [JobberOutboundKind.VISIT_CREATE]),
      // A work order's day and technician: the Schedule's own switches, as a job sent from it.
      ...(workOrderSendOff(this.config) ? [JobberOutboundKind.WORK_ORDER_VISIT] : []),
      ...(this.config.pushEditsEnabled ? [] : VISIT_EDIT_KINDS),
      // A reschedule request's notes are the console writing to a visit's job,
      // like its edits: they wait for the same switch.
      ...(this.config.pushEditsEnabled
        ? []
        : [JobberOutboundKind.RESCHEDULE_REQUESTED_NOTE, JobberOutboundKind.RESCHEDULE_DISMISSED_NOTE]),
      // It books a visit and deletes one: it waits for both switches.
      ...(this.config.tbpBookingEnabled && this.config.pushEditsEnabled
        ? []
        : [JobberOutboundKind.TBP_VISIT_UNSCHEDULE]),
    ];
  }

  private async send(
    organizationId: string,
    task: {
      id: string;
      inspectionId: string | null;
      tbpStopId: string | null;
      kind: JobberOutboundKind;
      jobberVisitId: string | null;
      jobberJobId: string | null;
      createdById: string | null;
      servicesNoteSentAt: Date | null;
      jobTitle: string | null;
      rescheduleRequestId: string | null;
    },
  ) {
    // A note about a reschedule request: it carries the request, not the inspection.
    if (
      task.kind === JobberOutboundKind.RESCHEDULE_REQUESTED_NOTE ||
      task.kind === JobberOutboundKind.RESCHEDULE_DISMISSED_NOTE
    )
      return this.sendRescheduleNote(organizationId, task);
    // The one kind with no inspection behind it: a visit with no day.
    if (task.kind === JobberOutboundKind.TBP_JOB_UNSCHEDULED) {
      if (!task.tbpStopId)
        throw new JobberError('This task has no plan stop to book from.', 'JOBBER_TASK_MISSING_STOP', 500);
      return this.bookUnscheduledJob(organizationId, task.id, task.tbpStopId);
    }
    // A planned visit whose inspection was deleted in the console: taking it
    // off Jobber needs only the visit and its job.
    if (task.kind === JobberOutboundKind.VISIT_CANCEL && !task.inspectionId)
      return this.pushCancellation(organizationId, task);
    // A booked visit unscheduled in the console: its inspection is already gone.
    if (task.kind === JobberOutboundKind.TBP_VISIT_UNSCHEDULE) {
      if (!task.tbpStopId)
        throw new JobberError('This task has no plan stop to unschedule.', 'JOBBER_TASK_MISSING_STOP', 500);
      return this.unscheduleVisit(organizationId, { ...task, tbpStopId: task.tbpStopId });
    }
    // Every other kind is about an inspection, and a row without one should
    // never have been enqueued.
    if (!task.inspectionId)
      throw new JobberError('This task has no inspection to send.', 'JOBBER_TASK_MISSING_INSPECTION', 500);
    const inspectionId = task.inspectionId;
    const inspectionTask = { ...task, inspectionId };

    if (task.kind === JobberOutboundKind.TBP_VISIT_CREATE)
      return this.bookVisit(organizationId, task.id, inspectionId);
    if (task.kind === JobberOutboundKind.VISIT_CREATE) return this.bookInspectionVisit(organizationId, inspectionTask);
    if (task.kind === JobberOutboundKind.WORK_ORDER_VISIT) return this.pushWorkOrderVisit(organizationId, inspectionTask);
    if (task.kind === JobberOutboundKind.VISIT_RESCHEDULE) return this.pushSchedule(organizationId, inspectionTask);
    if (task.kind === JobberOutboundKind.VISIT_ASSIGN) return this.pushAssignment(organizationId, inspectionTask);
    if (task.kind === JobberOutboundKind.VISIT_EDIT) return this.pushVisitText(organizationId, inspectionTask);
    if (task.kind === JobberOutboundKind.JOB_TITLE_EDIT) return this.pushJobTitle(organizationId, inspectionTask);
    if (task.kind === JobberOutboundKind.VISIT_CANCEL) return this.pushCancellation(organizationId, inspectionTask);

    // Only a completion reaches here, and a completion without a visit id is a
    // row that should never have been enqueued.
    if (!task.jobberVisitId)
      throw new JobberError(
        'This completion task has no Jobber visit to complete.',
        'JOBBER_TASK_MISSING_VISIT',
        500,
      );
    const jobberVisitId = task.jobberVisitId;
    // Not while the visit's other job is still to do: Jobber hears once, when
    // both are in. Checked before the services note, which goes with it.
    const companionsOpen = await this.prisma.inspection.count({
      where: {
        organizationId,
        jobberCompanionOfId: inspectionId,
        status: { notIn: [...DONE_INSPECTION_STATUSES, InspectionStatus.CANCELLED] },
      },
    });
    if (companionsOpen)
      throw new CompanionStillOpenError(
        'Waiting for the other inspection this visit booked to be submitted, then Jobber is told.',
      );
    // Before the completion, the order a technician would have done it in, and
    // so that a completion which then fails does not leave a finished visit
    // with no word on what was done.
    await this.sendServicesNote(organizationId, inspectionTask);
    /**
     * Jobber is told when the work was signed off, not when the outbox drained.
     *
     * The two differ by however long the queue waited — minutes normally, hours
     * after an outage — and the second is not a fact about the inspection.
     */
    const finalizedAt = await this.prisma.inspection.findUnique({
      where: { id: inspectionId },
      select: { finalizedAt: true },
    });
    const completion = await this.client.request<{ visitComplete: JobberUserErrors }>(
      organizationId,
      VISIT_COMPLETE_MUTATION,
      {
        visitId: jobberVisitId,
        input: { completedAt: (finalizedAt?.finalizedAt ?? new Date()).toISOString() },
      },
    );
    this.assertNoUserErrors(completion.visitComplete);

    if (!this.config.pushReportLink || !task.jobberJobId) return;
    const url = await this.reportLink(organizationId, inspectionId, task.createdById);
    if (!url) return;
    const note = await this.client.request<{ jobCreateNote: JobberUserErrors }>(
      organizationId,
      JOB_NOTE_CREATE_MUTATION,
      { jobId: task.jobberJobId, input: { message: `Inspection report: ${url}` } },
    );
    this.assertNoUserErrors(note.jobCreateNote);
  }

  /**
   * Posts the technician's services report to the visit's job.
   *
   * A job note because Jobber has no note on a visit -- a visit's Notes tab is
   * its job's notes -- and the office's jobs carry one visit each. Marked sent
   * on its own, because the completion that follows can still fail and retry.
   */
  private async sendServicesNote(
    organizationId: string,
    task: { id: string; inspectionId: string; jobberJobId: string | null; servicesNoteSentAt: Date | null },
  ) {
    if (!this.config.pushServicesNote || !task.jobberJobId || task.servicesNoteSentAt) return;
    const inspection = await this.prisma.inspection.findUnique({
      where: { id: task.inspectionId },
      select: {
        servicesReport: true,
        servicesReportedAt: true,
        submittedAt: true,
        jobberVisitDetails: true,
        inspectionType: true,
        areas: { select: { completionStatus: true } },
        assignments: {
          where: { isCurrent: true },
          take: 1,
          select: { technician: { select: { displayName: true } } },
        },
      },
    });
    if (!inspection?.servicesReport) return;
    const message = jobberServicesNote({
      report: inspection.servicesReport as unknown as VisitServicesReport,
      details: inspection.jobberVisitDetails,
      inspectionType: inspection.inspectionType,
      inspectionDone: inspection.areas.some((area) => area.completionStatus === InspectionAreaCompletionStatus.COMPLETED),
      technicianName: inspection.assignments[0]?.technician.displayName ?? null,
      recordedAt: inspection.servicesReportedAt ?? inspection.submittedAt ?? new Date(),
    });
    if (!message) return;
    const note = await this.client.request<{ jobCreateNote: JobberUserErrors }>(
      organizationId,
      JOB_NOTE_CREATE_MUTATION,
      { jobId: task.jobberJobId, input: { message } },
    );
    this.assertNoUserErrors(note.jobCreateNote);
    await this.prisma.jobberOutboundTask.update({
      where: { id: task.id },
      data: { servicesNoteSentAt: new Date() },
    });
  }

  /**
   * Posts a reschedule request's note on its visit's job: what a technician
   * asked, or that the office decided not to book it again.
   *
   * Read when sent, so the note says what the request says now. Refused for
   * good when there is no request or no job: a retry cannot find either.
   */
  private async sendRescheduleNote(
    organizationId: string,
    task: { kind: JobberOutboundKind; jobberJobId: string | null; rescheduleRequestId: string | null },
  ) {
    const request = task.rescheduleRequestId
      ? await this.prisma.rescheduleRequest.findFirst({
          where: { id: task.rescheduleRequestId, organizationId },
          select: {
            kind: true,
            reason: true,
            preferredOn: true,
            dismissReason: true,
            createdAt: true,
            requestedBy: { select: { displayName: true } },
            resolvedBy: { select: { displayName: true } },
            inspection: { select: { scheduledAt: true, jobberJobId: true } },
          },
        })
      : null;
    if (!request)
      throw new JobberError('The reschedule request this note is about no longer exists.', 'JOBBER_NOTE_UNSENDABLE', 404);
    const jobId = task.jobberJobId ?? request.inspection.jobberJobId;
    if (!jobId)
      throw new JobberError('This visit has no Jobber job to put the note on.', 'JOBBER_NOTE_UNSENDABLE', 404);
    const message =
      task.kind === JobberOutboundKind.RESCHEDULE_REQUESTED_NOTE
        ? rescheduleRequestedNote({
            reason: request.reason,
            preferredOn: request.preferredOn,
            scheduledAt: request.inspection.scheduledAt,
            technicianName: request.requestedBy?.displayName ?? null,
            requestedAt: request.createdAt,
          })
        : rescheduleDismissedNote({
            beforeVisit: request.kind === 'BEFORE_VISIT',
            dismissReason: request.dismissReason,
            scheduledAt: request.inspection.scheduledAt,
            dismissedBy: request.resolvedBy?.displayName ?? null,
          });
    const note = await this.client.request<{ jobCreateNote: JobberUserErrors }>(
      organizationId,
      JOB_NOTE_CREATE_MUTATION,
      { jobId, input: { message } },
    );
    this.assertNoUserErrors(note.jobCreateNote);
  }

  /** Books a benefit-package visit for a published plan stop. */
  private async bookVisit(organizationId: string, taskId: string, inspectionId: string) {
    if (!this.config.tbpBookingEnabled)
      // A separate switch from JOBBER_SYNC_ENABLED, because this is the only
      // path that creates work in somebody else's calendar. Publishing a plan
      // while this is off produces every inspection here and leaves the visits
      // queued — which is the right way to try the whole thing once.
      throw new JobberError(
        'Booking visits in Jobber is switched off (JOBBER_TBP_WRITE_ENABLED).',
        'JOBBER_TBP_WRITE_DISABLED',
        503,
      );

    const stop = await this.prisma.tbpQuarterPlanStop.findUnique({
      where: { inspectionId },
      select: {
        visitTitle: true,
        visitDetails: true,
        scheduledOn: true,
        zone: true,
        propertywareBuildingId: true,
        propertywareUnitId: true,
        plan: { select: { quarterYear: true, quarterNumber: true, jobberUnassigned: true } },
      },
    });
    if (!stop?.visitTitle || !stop.scheduledOn || !stop.propertywareBuildingId)
      throw new JobberError(
        'This inspection has no plan stop to book from.',
        'JOBBER_TBP_STOP_MISSING',
        500,
      );

    // Read when it is sent rather than when it was published, as a console
    // booking is: between the two the office may have moved the day, changed
    // the technician or edited the Details on the inspection.
    const inspection = await this.prisma.inspection.findFirst({
      where: { id: inspectionId, organizationId },
      select: {
        status: true,
        scheduledAt: true,
        jobberVisitId: true,
        jobberVisitTitle: true,
        jobberVisitDetails: true,
        assignments: {
          where: { isCurrent: true },
          take: 1,
          select: { technician: { select: { email: true } } },
        },
      },
    });
    // Booked already: the claim committed, and only marking the task sent did not.
    if (inspection?.jobberVisitId) return;
    if (!inspection || inspection.status === InspectionStatus.CANCELLED)
      throw new JobberError(
        'The inspection was cancelled before its visit was booked in Jobber.',
        'JOBBER_BOOKING_CANCELLED',
        409,
      );
    this.refuseOutsideThePackage(stop.zone);

    const link = await this.bookableProperty(organizationId, {
      buildingId: stop.propertywareBuildingId,
      unitId: stop.propertywareUnitId,
    });
    /**
     * On the visit, as the plan's day was: the technician the plan chose, when
     * Jobber knows them. Unknown books it unassigned, and the sync keeps ours.
     *
     * Unless the plan says to send the whole quarter out unassigned, which the
     * office asks for when it means to hand the visits round in Jobber itself.
     * The lookup is skipped rather than its answer discarded — there is nothing
     * to ask Jobber about, and one query per visit across several hundred is
     * worth not making.
     *
     * This does not unassign the inspection *here*. The plan routed the day for
     * a technician, the phone reads that assignment, and the console's calendar
     * is built from it; only Jobber's copy is left blank.
     */
    const technicianJobberId = stop.plan.jobberUnassigned
      ? null
      : await jobberUserIdForEmail(
          this.prisma,
          organizationId,
          inspection.assignments[0]?.technician.email,
        );
    await this.createVisitInJobber(organizationId, taskId, inspectionId, {
      jobberPropertyId: link.jobberPropertyId,
      // The job title carries no address; the visit title does. That is the
      // office's convention, and the visit title is the one the importer reads.
      jobTitle: jobTitle(stop.zone, stop.plan.quarterYear, stop.plan.quarterNumber),
      visitTitle: inspection.jobberVisitTitle ?? stop.visitTitle,
      instructions: inspection.jobberVisitDetails ?? stop.visitDetails,
      date: inspection.scheduledAt.toISOString().slice(0, 10),
      teamMemberIds: technicianJobberId ? [technicianJobberId] : [],
    });
  }

  /**
   * Puts a visit the planner could not place into Jobber's unscheduled work.
   *
   * The office (2026-09-20): "those needs to an attention should be reflected
   * also into the unscheduled appointment". The job is created as any
   * benefit-package job is, and its visit is created with no schedule on it, so
   * it waits in Jobber's Unscheduled list for the office to drag it onto a day.
   *
   * The visit's title and instructions are ours for the same reason they are on
   * a booked visit: `benefitPackageInspectionInDetails` reads the instructions
   * to decide this is an occupied or an HVAC inspection, and that is how the
   * visit comes back here as an inspection once it has a day.
   *
   * The job carries the visit's title rather than the plain zone one, because
   * an unscheduled job is read in a list with no property beside it -- which is
   * how the office's own unscheduled work is titled.
   */
  private async bookUnscheduledJob(organizationId: string, taskId: string, stopId: string) {
    if (!this.config.tbpBookingEnabled)
      throw new JobberError(
        'Booking visits in Jobber is switched off (JOBBER_TBP_WRITE_ENABLED).',
        'JOBBER_TBP_WRITE_DISABLED',
        503,
      );

    const stop = await this.prisma.tbpQuarterPlanStop.findFirst({
      where: { id: stopId, organizationId },
      select: {
        status: true,
        visitTitle: true,
        visitDetails: true,
        zone: true,
        propertywareBuildingId: true,
        propertywareUnitId: true,
        inspectionId: true,
      },
    });
    if (!stop?.visitTitle || !stop.propertywareBuildingId)
      throw new JobberError('This visit has nothing to book from.', 'JOBBER_TBP_STOP_MISSING', 500);
    // Given a day here while the task waited: the ordinary booking has it now.
    if (stop.inspectionId || stop.status !== TbpStopStatus.UNSCHEDULED) return;
    this.refuseOutsideThePackage(stop.zone);

    const link = await this.bookableProperty(organizationId, {
      buildingId: stop.propertywareBuildingId,
      unitId: stop.propertywareUnitId,
    });
    await this.createUnscheduledVisitInJobber(organizationId, taskId, stopId, {
      jobberPropertyId: link.jobberPropertyId,
      jobTitle: stop.visitTitle,
      visitTitle: stop.visitTitle,
      instructions: stop.visitDetails,
    });
  }

  /**
   * Books the visit a coordinator asked for when creating an occupied inspection.
   *
   * Read when it is sent rather than when it was queued: the day, and who is
   * assigned, may have changed in between. The title and Details were written
   * onto the inspection at creation -- the text the console previewed -- and
   * the job's title rides on the task.
   */
  private async bookInspectionVisit(
    organizationId: string,
    task: { id: string; inspectionId: string; jobTitle: string | null },
  ) {
    if (!this.config.bookingEnabled)
      throw new JobberError(
        'Booking visits in Jobber is switched off (JOBBER_BOOKING_ENABLED).',
        'JOBBER_BOOKING_DISABLED',
        503,
      );
    const inspection = await this.prisma.inspection.findFirst({
      where: { id: task.inspectionId, organizationId },
      select: {
        status: true,
        scheduledAt: true,
        jobberVisitId: true,
        jobberVisitTitle: true,
        jobberVisitDetails: true,
        propertywareBuildingId: true,
        propertywareUnitId: true,
        assignments: {
          where: { isCurrent: true },
          take: 1,
          select: { technician: { select: { email: true } } },
        },
      },
    });
    // Booked already: the claim committed, and only marking the task sent did not.
    if (inspection?.jobberVisitId) return;
    if (!inspection || inspection.status === InspectionStatus.CANCELLED)
      throw new JobberError(
        'The inspection was cancelled before its visit was booked in Jobber.',
        'JOBBER_BOOKING_CANCELLED',
        409,
      );
    if (!inspection.jobberVisitTitle || !inspection.propertywareBuildingId)
      throw new JobberError('This inspection has no visit to book.', 'JOBBER_BOOKING_TEXT_MISSING', 500);

    const link = await this.bookableProperty(organizationId, {
      buildingId: inspection.propertywareBuildingId,
      unitId: inspection.propertywareUnitId,
    });
    const technicianJobberId = await jobberUserIdForEmail(
      this.prisma,
      organizationId,
      inspection.assignments[0]?.technician.email,
    );
    await this.createVisitInJobber(organizationId, task.id, task.inspectionId, {
      jobberPropertyId: link.jobberPropertyId,
      jobTitle: task.jobTitle ?? inspection.jobberVisitTitle,
      visitTitle: inspection.jobberVisitTitle,
      instructions: inspection.jobberVisitDetails,
      date: inspection.scheduledAt.toISOString().slice(0, 10),
      teamMemberIds: technicianJobberId ? [technicianJobberId] : [],
    });
  }

  /**
   * Never a benefit-package visit in a zone the package does not cover.
   *
   * Zone 5 left the package on 2026-10-02 (`NON_TBP_ZONES`), and generation
   * stopped making its visits -- but a stop made before then could still be
   * waiting to be booked. One was, on 2026-10-16: a visit with no day, refused
   * for want of a Jobber property since September, queued again once the
   * property could be matched by its address. Refused for good here, and with
   * its own message, so a property found later never queues it again.
   */
  private refuseOutsideThePackage(zone: string | null) {
    if (isTbpZone(zone)) return;
    throw new JobberError(
      `Zone ${zoneNumberOf(zone)} is not part of the benefit package, so its visits are not booked in Jobber.`,
      'JOBBER_TBP_ZONE_NOT_IN_PACKAGE',
      422,
    );
  }

  /** The Jobber property to book against, or the reason there is none. */
  private async bookableProperty(organizationId: string, place: { buildingId: string; unitId: string | null }) {
    const link = await linkedJobberProperty(this.prisma, organizationId, place);
    if (link.status === 'LINKED') return link;
    // Refused rather than guessed. Booking against the wrong property sends a
    // technician to somebody else's home.
    throw link.status === 'AMBIGUOUS'
      ? new JobberError(
          'This property is linked to more than one Jobber property.',
          'JOBBER_PROPERTY_AMBIGUOUS',
          422,
        )
      : new JobberError(PROPERTY_NOT_LINKED, 'JOBBER_PROPERTY_NOT_LINKED', 422);
  }

  /**
   * The job a booking's visit goes on: made, unless an earlier attempt's
   * request went unanswered and Jobber made it then (`jobber-create-once.ts`).
   * Its id is kept, and the mark cleared, in one write.
   */
  private async makeJobOnce(
    organizationId: string,
    taskId: string,
    booking: { jobberPropertyId: string; jobTitle: string },
  ): Promise<string> {
    const id = await this.makeOnce(organizationId, taskId, 'job', booking.jobberPropertyId, booking.jobTitle, async () => {
      const created = await this.client.request<{
        jobCreate: JobberUserErrors & { job?: { id: string } | null };
      }>(organizationId, JOB_CREATE_MUTATION, {
        input: {
          propertyId: booking.jobberPropertyId,
          title: booking.jobTitle,
          invoicing: TBP_JOB_INVOICING,
        },
      });
      this.assertNoUserErrors(created.jobCreate);
      const made = created.jobCreate.job?.id;
      if (!made) throw new JobberError('Jobber created no job.', 'JOBBER_JOB_NOT_CREATED', 502);
      return made;
    });
    await this.prisma.jobberOutboundTask.update({
      where: { id: taskId },
      data: { jobberJobId: id, jobCreateUnansweredAt: null },
    });
    return id;
  }

  /**
   * One visit on a job, made unless Jobber already made it for this task. The
   * mark stays until the task is sent: a visit made and then not kept here --
   * the write after it failing -- is found on the next attempt, not made twice.
   */
  private makeVisitOnce(
    organizationId: string,
    taskId: string,
    jobId: string,
    visit: { title: string | null; instructions: string | null; schedule?: Record<string, unknown> },
  ): Promise<string> {
    return this.makeOnce(organizationId, taskId, 'visit', jobId, visit.title, async () => {
      const booked = await this.client.request<{
        visitCreate: JobberUserErrors & { createdVisits?: { id: string }[] | null };
      }>(organizationId, VISIT_CREATE_MUTATION, { jobId, input: { visits: [visit] } });
      this.assertNoUserErrors(booked.visitCreate);
      const made = booked.visitCreate.createdVisits?.[0]?.id;
      if (!made) throw new JobberError('Jobber created no visit.', 'JOBBER_VISIT_NOT_CREATED', 502);
      return made;
    });
  }

  private async makeOnce(
    organizationId: string,
    taskId: string,
    what: MadeKind,
    parentId: string,
    title: string | null,
    create: () => Promise<string>,
  ): Promise<string> {
    const column = what === 'job' ? 'jobCreateUnansweredAt' : 'visitCreateUnansweredAt';
    const task = await this.prisma.jobberOutboundTask.findUnique({
      where: { id: taskId },
      select: { jobCreateUnansweredAt: true, visitCreateUnansweredAt: true },
    });
    const made = await createOnce({
      what,
      parentId,
      title,
      unansweredAt: task?.[column] ?? null,
      ask: (query, variables) => this.client.request(organizationId, query, variables),
      known: (ids) => this.somebodys(organizationId, taskId, what, ids),
      create,
      mark: (at) => this.prisma.jobberOutboundTask.update({ where: { id: taskId }, data: { [column]: at } }),
    });
    if (made.found)
      this.logger.warn({ event: 'jobber_create_found_not_made', organizationId, taskId, what, jobberId: made.id });
    return made.id;
  }

  /** Which of these Jobber jobs or visits are already another record's here. */
  private async somebodys(organizationId: string, taskId: string, what: MadeKind, ids: string[]): Promise<string[]> {
    const column = what === 'job' ? 'jobberJobId' : 'jobberVisitId';
    const held = { organizationId, [column]: { in: ids } };
    const select = { jobberJobId: true, jobberVisitId: true };
    const rows = await Promise.all([
      this.prisma.jobberOutboundTask.findMany({ where: { ...held, id: { not: taskId } }, select }),
      this.prisma.inspection.findMany({ where: held, select }),
      this.prisma.tbpQuarterPlanStop.findMany({ where: held, select }),
      this.prisma.scheduleJobberJob.findMany({ where: held, select }),
      // A visit the sync has met and given to no inspection is nobody's yet.
      this.prisma.jobberVisitImport.findMany({ where: { ...held, inspectionId: { not: null } }, select }),
    ]);
    return rows.flat().flatMap((row) => (row[column] ? [row[column]] : []));
  }

  /**
   * Creates the job and a visit with no day on it.
   *
   * The same two mutations as a booked visit, with the schedule left off: a
   * visit with no schedule is what Jobber lists as unscheduled work, which is
   * where the office wanted the visits the planner could not place
   * (2026-09-20). The title and the instructions are ours, so the visit carries
   * the "+ Occupied Inspection" phrase the importer reads.
   *
   * The visit is deliberately **not** claimed as imported. A booked visit is
   * marked ours so the sync leaves it alone; this one has to be picked up by
   * the sync the moment the office gives it a day, because that is what creates
   * the inspection.
   */
  private async createUnscheduledVisitInJobber(
    organizationId: string,
    taskId: string,
    stopId: string,
    booking: { jobberPropertyId: string; jobTitle: string; visitTitle: string; instructions: string | null },
  ) {
    const existing = await this.prisma.jobberOutboundTask.findUnique({
      where: { id: taskId },
      select: { jobberJobId: true },
    });

    // Reuse the job a previous attempt created, as a booked visit does: without
    // it a failure between the two mutations leaves an orphan job behind.
    let jobId = existing?.jobberJobId ?? null;
    if (!jobId) {
      jobId = await this.makeJobOnce(organizationId, taskId, booking);
    }

    const visitId = await this.makeVisitOnce(organizationId, taskId, jobId, {
      title: booking.visitTitle,
      instructions: booking.instructions,
      // No schedule: this is the whole point of the kind.
    });

    await this.prisma.$transaction(async (tx) => {
      await tx.jobberOutboundTask.update({ where: { id: taskId }, data: { jobberVisitId: visitId, jobberJobId: jobId } });
      // On the stop, so the plan can say which Jobber visit is waiting for a
      // day -- and so the sync can put the inspection back on this stop when it
      // gets one.
      await tx.tbpQuarterPlanStop.update({
        where: { id: stopId },
        data: { jobberVisitId: visitId, jobberJobId: jobId },
      });
    });
  }

  /**
   * Creates the job and its one visit, then claims the visit as ours.
   *
   * Two mutations, because the office's own jobs are one-off with a single
   * visit each — 115 live TBP visits across 115 distinct jobs — so there is no
   * recurring job to hang a new visit on. `jobCreate` makes the job bare and
   * `visitCreate` supplies the title and instructions, rather than letting
   * Jobber mint the visit from the job's scheduling: the visit's instructions
   * are what `benefitPackageInspectionInDetails` reads to decide this is an
   * occupied or HVAC inspection at all, and they have to be ours.
   *
   * Not transactional, and cannot be. If the job is created and the visit fails,
   * the job id is written to the task first so the retry books the visit onto
   * the job that already exists instead of making a second one.
   */
  private async createVisitInJobber(
    organizationId: string,
    taskId: string,
    inspectionId: string,
    booking: {
      jobberPropertyId: string;
      jobTitle: string;
      visitTitle: string;
      instructions: string | null;
      /** The whole day the visit is booked for, "2026-10-06". */
      date: string;
      /** Jobber user ids to put on the visit; empty books it unassigned. */
      teamMemberIds: string[];
    },
  ) {
    const existing = await this.prisma.jobberOutboundTask.findUnique({
      where: { id: taskId },
      select: { jobberJobId: true },
    });

    // Reuse the job a previous attempt created. Without this a failure between
    // the two mutations leaves an orphan job behind on every retry.
    let jobId = existing?.jobberJobId ?? null;
    if (!jobId) {
      jobId = await this.makeJobOnce(organizationId, taskId, booking);
    }

    const date = booking.date;
    const visitId = await this.makeVisitOnce(organizationId, taskId, jobId, {
      title: booking.visitTitle,
      instructions: booking.instructions,
      schedule: {
        // Date and timezone without a time: the visit is booked for a
        // whole day, which is exactly what `Inspection.scheduledAt`
        // (`@db.Date`) means. Inventing a clock time would put an
        // arrival promise on the technician's calendar that nothing here
        // can keep.
        startAt: { date, timezone: VISIT_TIMEZONE },
        endAt: { date, timezone: VISIT_TIMEZONE },
        // Nobody is notified by Jobber: the plan tells the office about a
        // quarter, and this app already tells a technician they are assigned.
        notifyTeam: false,
        ...(booking.teamMemberIds.length ? { teamMemberIdsToAssign: booking.teamMemberIds } : {}),
      },
    });

    await this.claimVisit(organizationId, taskId, inspectionId, visitId, jobId);
  }

  /** The visit a console edit is for. Set when the edit was queued; its absence is a bad row. */
  private editedVisit(task: { jobberVisitId: string | null }): string {
    if (!task.jobberVisitId)
      throw new JobberError('This change has no Jobber visit to apply to.', 'JOBBER_TASK_MISSING_VISIT', 500);
    return task.jobberVisitId;
  }

  private async editedInspection<S extends Prisma.InspectionSelect>(
    organizationId: string,
    inspectionId: string,
    select: S,
  ) {
    const inspection = await this.prisma.inspection.findFirst({ where: { id: inspectionId, organizationId }, select });
    if (!inspection)
      throw new JobberError(
        'The inspection this change belongs to no longer exists.',
        'JOBBER_EDIT_INSPECTION_MISSING',
        404,
      );
    return inspection;
  }

  /**
   * Moves the visit to the inspection's day.
   *
   * A visit that had a clock time keeps it: the console moves the window to the
   * new day, and it is sent as that day and time in Texas. A whole-day visit
   * stays whole-day.
   */
  private async pushSchedule(organizationId: string, task: { inspectionId: string; jobberVisitId: string | null }) {
    const visitId = this.editedVisit(task);
    const inspection = await this.editedInspection(organizationId, task.inspectionId, {
      scheduledAt: true,
      scheduledStartAt: true,
      scheduledEndAt: true,
    });
    const day = inspection.scheduledAt.toISOString().slice(0, 10);
    const timed = Boolean(inspection.scheduledStartAt && inspection.scheduledEndAt);
    const at = (instant: Date | null) =>
      timed && instant
        ? { date: businessDate(instant), time: businessClockTime(instant), timezone: VISIT_TIMEZONE }
        : { date: day, timezone: VISIT_TIMEZONE };
    const response = await this.client.request<{ visitEditSchedule: JobberUserErrors }>(
      organizationId,
      VISIT_EDIT_SCHEDULE_MUTATION,
      { id: visitId, input: { startAt: at(inspection.scheduledStartAt), endAt: at(inspection.scheduledEndAt) } },
    );
    this.assertNoUserErrors(response.visitEditSchedule);
  }

  /**
   * Puts the inspection's current technician on the visit, or nobody.
   *
   * Nobody when there is no technician, and when Jobber has never reported a
   * user with their email: an unassigned Jobber visit is one the sync leaves
   * our assignment alone on, where the old assignee would be put back.
   */
  private async pushAssignment(organizationId: string, task: { inspectionId: string; jobberVisitId: string | null }) {
    const visitId = this.editedVisit(task);
    await this.editedInspection(organizationId, task.inspectionId, { id: true });
    const current = await this.prisma.inspectionAssignment.findFirst({
      where: { inspectionId: task.inspectionId, isCurrent: true },
      select: { technician: { select: { email: true } } },
    });
    const jobberUserId = current
      ? await jobberUserIdForEmail(this.prisma, organizationId, current.technician.email)
      : null;
    const response = await this.client.request<{ visitEditAssignedUsers: JobberUserErrors }>(
      organizationId,
      VISIT_EDIT_ASSIGNED_USERS_MUTATION,
      { visitId, input: { assignedUserIds: jobberUserId ? [jobberUserId] : [] } },
    );
    this.assertNoUserErrors(response.visitEditAssignedUsers);
  }

  /**
   * Puts a work order's day and technician on its Jobber job's visit
   * (2026-12-18; see `work-order-visit-push.ts`).
   *
   * The job is read from Jobber first: the visit to use is most often the one
   * with no day, which the sync never stores. A visit still to do is moved to
   * the day and given the person; a job with none gets a visit. The visit used
   * is written on the task the moment it is known, so a retry after a failure
   * half way edits that visit and never makes a second.
   *
   * Nobody is put on it when Jobber has no user with the technician's email --
   * the day still goes -- as for any assignment sent from here. While the live
   * test names people, only their work is sent; anything else is refused with
   * the reason, for the card.
   *
   * A work order finished or cancelled since it was queued is owed nothing.
   *
   * Calls to Jobber a send: one read, then two edits or one create. Not a
   * billed provider. Nobody is notified by Jobber: this app told the
   * technician when they were assigned.
   */
  private async pushWorkOrderVisit(
    organizationId: string,
    task: { id: string; inspectionId: string; jobberVisitId: string | null; jobberJobId: string | null; createdById: string | null },
  ) {
    const order = await this.prisma.inspection.findFirst({
      where: { id: task.inspectionId, organizationId },
      select: {
        source: true,
        status: true,
        scheduledAt: true,
        scheduledStartAt: true,
        scheduledEndAt: true,
        jobberJobId: true,
        propertywareBuildingId: true,
        propertywareUnitId: true,
        propertywareBuilding: { select: { name: true, addressLine1: true } },
        workOrderImports: {
          where: { status: WorkOrderImportStatus.PROCESSED },
          orderBy: { lastReceivedAt: 'desc' },
          take: 1,
          select: { payload: true },
        },
        assignments: { where: { isCurrent: true }, select: { technician: { select: { email: true } } } },
      },
    });
    if (!order)
      throw new JobberError('The work order this is for no longer exists.', 'JOBBER_EDIT_INSPECTION_MISSING', 404);
    if (
      order.source !== InspectionSource.WORK_ORDER ||
      order.status === InspectionStatus.CANCELLED ||
      DONE_INSPECTION_STATUSES.includes(order.status)
    )
      return;
    const technician = order.assignments[0]?.technician ?? null;
    const jobberUserId = technician ? await jobberUserIdForEmail(this.prisma, organizationId, technician.email) : null;
    if (!guardAllows(this.config.scheduleEditsLiveOnly, technician ? { jobberUserId, email: technician.email } : null))
      throw new JobberError(WORK_ORDER_GUARDED, 'JOBBER_SCHEDULE_EDITS_GUARDED', 409);

    const held = order.jobberJobId ?? task.jobberJobId;
    // Nobody on it and no job in Jobber: there is nothing there to change, and a job is not made for nobody.
    if (!held && !technician) return;
    const madeJob = held ? null : await this.makeWorkOrderJob(organizationId, task, order);
    const jobId = held ?? madeJob!.jobId;
    // The work order names its job from here on, so the sync follows the job's visit as for any other.
    if (!order.jobberJobId)
      await this.prisma.inspection.updateMany({
        where: { id: task.inspectionId, organizationId, jobberJobId: null },
        data: { jobberJobId: jobId },
      });

    const read = await this.client.request<{
      job?: { title?: string | null; visits?: { nodes?: JobVisitNode[] | null } | null } | null;
    }>(organizationId, WORK_ORDER_JOB_VISITS_QUERY, { id: jobId });
    if (!read.job)
      throw new JobberError("Jobber no longer has this work order's job.", 'JOBBER_WORK_ORDER_JOB_GONE', 404);

    const day = order.scheduledAt.toISOString().slice(0, 10);
    const timed = Boolean(order.scheduledStartAt && order.scheduledEndAt);
    const at = (instant: Date | null) =>
      timed && instant
        ? { date: businessDate(instant), time: businessClockTime(instant), timezone: VISIT_TIMEZONE }
        : { date: day, timezone: VISIT_TIMEZONE };
    const refusedBy = (payload: JobberUserErrors | null | undefined) => {
      const said = payload?.userErrors?.[0]?.message;
      if (said) throw new JobberError(`Jobber refused it: ${said.slice(0, 200)}`, 'JOBBER_USER_ERROR', 422);
    };

    const visit = visitForWorkOrder(read.job.visits?.nodes ?? [], task.jobberVisitId);
    let visitId = visit?.id ?? null;
    if (visitId) {
      // Written first: whatever fails after, the next try is about this visit.
      if (visitId !== task.jobberVisitId)
        await this.prisma.jobberOutboundTask.update({ where: { id: task.id }, data: { jobberVisitId: visitId, jobberJobId: jobId } });
      const moved = await this.client.request<{ visitEditSchedule: JobberUserErrors }>(
        organizationId,
        VISIT_EDIT_SCHEDULE_MUTATION,
        { id: visitId, input: { startAt: at(order.scheduledStartAt), endAt: at(order.scheduledEndAt) } },
      );
      refusedBy(moved.visitEditSchedule);
      const assigned = await this.client.request<{ visitEditAssignedUsers: JobberUserErrors }>(
        organizationId,
        VISIT_EDIT_ASSIGNED_USERS_MUTATION,
        { visitId, input: { assignedUserIds: jobberUserId ? [jobberUserId] : [] } },
      );
      refusedBy(assigned.visitEditAssignedUsers);
    } else {
      const made = await this.client.request<{
        visitCreate: JobberUserErrors & { createdVisits?: { id: string }[] | null };
      }>(organizationId, VISIT_CREATE_MUTATION, {
        jobId,
        input: {
          visits: [
            {
              // The job's own title, as a visit the office adds in Jobber is named.
              title: read.job.title?.trim() || 'Maintenance work order',
              schedule: {
                startAt: at(order.scheduledStartAt),
                endAt: at(order.scheduledEndAt),
                notifyTeam: false,
                ...(jobberUserId ? { teamMemberIdsToAssign: [jobberUserId] } : {}),
              },
            },
          ],
        },
      });
      refusedBy(made.visitCreate);
      visitId = made.visitCreate.createdVisits?.[0]?.id ?? null;
      if (!visitId) throw new JobberError('Jobber made no visit.', 'JOBBER_VISIT_NOT_CREATED', 502);
      await this.prisma.jobberOutboundTask.update({ where: { id: task.id }, data: { jobberVisitId: visitId, jobberJobId: jobId } });
    }

    await this.prisma.auditLog.create({
      data: {
        organizationId,
        actorUserId: task.createdById,
        action: 'WORK_ORDER_SENT_TO_JOBBER',
        entityType: 'Inspection',
        entityId: task.inspectionId,
        metadata: { jobberJobId: jobId, jobberVisitId: visitId, madeVisit: !visit, madeJob: Boolean(madeJob), scheduledOn: day, jobberUserId },
      },
    });
  }

  /**
   * The Jobber job of a work order that has none, made here (the office,
   * 2026-12-21, of work order 45050: "why this one not on jobber?").
   *
   * The maintenance app makes a work order's job when one of our crews is put
   * on it, once: when Jobber has no property it can match by name, or refuses,
   * it gives up and nothing there tries again, so the work order's day and
   * technician had nowhere in Jobber to go.
   *
   * On the property this app has linked to the building, never a guess; named
   * as the maintenance app names its jobs, ending in the work order's number;
   * billed as the office's one-off jobs are. Made once: an attempt Jobber never
   * answered is looked for before another is made (`jobber-create-once.ts`),
   * and the job's id is kept on the task the moment it is known.
   *
   * Calls to Jobber: one mutation. Not a billed provider.
   */
  private async makeWorkOrderJob(
    organizationId: string,
    task: { id: string; inspectionId: string; createdById: string | null },
    order: {
      propertywareBuildingId: string | null;
      propertywareUnitId: string | null;
      propertywareBuilding: { name: string | null; addressLine1: string | null } | null;
      workOrderImports: { payload: unknown }[];
    },
  ): Promise<{ jobId: string }> {
    // Read field by field, not through the hand-off's whole schema: a hand-off stored before a
    // field was added still names its work order.
    const wo = ((order.workOrderImports[0]?.payload ?? {}) as { work_order?: Record<string, unknown> }).work_order ?? {};
    const words = (value: unknown) => (typeof value === 'string' && value.trim() ? value.trim() : null);
    const title = workOrderJobTitle({
      number: typeof wo.number === 'number' && Number.isInteger(wo.number) ? wo.number : null,
      building: order.propertywareBuilding?.name ?? order.propertywareBuilding?.addressLine1 ?? null,
      zone: words(wo.zone),
      category: words(wo.category),
    });
    if (!title || !order.propertywareBuildingId)
      throw new JobberError(
        'This work order has no number or no property here, so its Jobber job cannot be made from here. Make the job in Jobber.',
        'JOBBER_WORK_ORDER_NO_JOB',
        422,
      );
    const link = await this.bookableProperty(organizationId, {
      buildingId: order.propertywareBuildingId,
      unitId: order.propertywareUnitId,
    });
    const jobId = await this.makeJobOnce(organizationId, task.id, { jobberPropertyId: link.jobberPropertyId, jobTitle: title });
    await this.prisma.auditLog.create({
      data: {
        organizationId,
        actorUserId: task.createdById,
        action: 'WORK_ORDER_JOB_MADE_IN_JOBBER',
        entityType: 'Inspection',
        entityId: task.inspectionId,
        metadata: { jobberJobId: jobId, jobberPropertyId: link.jobberPropertyId, title },
      },
    });
    // No instructions go with it: those are the office's to write (2026-12-21).
    return { jobId };
  }

  /** Writes the inspection's visit title and Details onto the visit. */
  private async pushVisitText(organizationId: string, task: { inspectionId: string; jobberVisitId: string | null }) {
    const visitId = this.editedVisit(task);
    const inspection = await this.editedInspection(organizationId, task.inspectionId, {
      jobberVisitTitle: true,
      jobberVisitDetails: true,
    });
    const response = await this.client.request<{ visitEdit: JobberUserErrors }>(organizationId, VISIT_EDIT_MUTATION, {
      id: visitId,
      attributes: {
        ...(inspection.jobberVisitTitle != null ? { title: inspection.jobberVisitTitle } : {}),
        instructions: inspection.jobberVisitDetails ?? '',
      },
    });
    this.assertNoUserErrors(response.visitEdit);
  }

  /**
   * Renames the visit's Jobber job to name the kind its inspection is now: a
   * move-in made a move-out here, or back (the user, 2026-12-17: "Also rename
   * in Jobber").
   *
   * The title is read from Jobber when this is sent and only the kind's words
   * are swapped ("Zone 2 - Move in inspection" -> "Zone 2 - Move out
   * inspection"), so whatever else the office has written on the job stays.
   * Nothing is sent when the title already names the right kind, names both or
   * neither, or when another inspection here on the same job is still the
   * other kind -- the title names that one too.
   */
  private async pushJobTitle(organizationId: string, task: { inspectionId: string; jobberJobId: string | null }) {
    if (!task.jobberJobId)
      throw new JobberError('This change has no Jobber job to apply to.', 'JOBBER_TASK_MISSING_JOB', 500);
    const jobberJobId = task.jobberJobId;
    const inspection = await this.editedInspection(organizationId, task.inspectionId, { inspectionType: true });
    const otherKindOnJob = await this.prisma.inspection.count({
      where: {
        organizationId,
        jobberJobId,
        id: { not: task.inspectionId },
        status: { not: InspectionStatus.CANCELLED },
        inspectionType: { in: [InspectionType.MOVE_IN, InspectionType.MOVE_OUT], not: inspection.inspectionType },
      },
    });
    if (otherKindOnJob) return;

    const read = await this.client.request<{ job: { title: string | null } | null }>(organizationId, JOB_TITLE_QUERY, {
      id: jobberJobId,
    });
    const before = read.job?.title ?? null;
    const after = titleForInspectionType(before, inspection.inspectionType);
    if (!before || !after || after === before) return;

    const mutation = await jobEditMutation((query, variables = {}) =>
      this.client.request(organizationId, query, variables),
    );
    const response = await this.client.request<{ jobEdit: JobberUserErrors }>(organizationId, mutation, {
      jobId: jobberJobId,
      input: { title: after },
    });
    this.assertNoUserErrors(response.jobEdit);
  }

  /**
   * Takes a cancelled inspection's visit off Jobber's schedule.
   *
   * Closes the job with its open visits removed, which the office chose: the
   * job stays as closed history and can be reopened. Only when Jobber says the
   * job has no other open visit -- most of the office's jobs hold one, but 37 of
   * the ones imported hold two to five, and closing a job with other work on it
   * would take that work off the schedule too. Then only this visit is deleted,
   * and so it is when the job has more visits than one page shows.
   *
   * A visit unpublished before Jobber had made it leaves only its job, and that
   * is closed the same way -- unless something else is open on it by now, or it
   * is not in Jobber any more: then there is nothing of ours left to remove.
   */
  private async pushCancellation(
    organizationId: string,
    task: { jobberVisitId: string | null; jobberJobId: string | null },
  ) {
    const visitId = task.jobberVisitId;
    if (!visitId && !task.jobberJobId)
      throw new JobberError('This change has no Jobber visit to apply to.', 'JOBBER_TASK_MISSING_VISIT', 500);
    const job = task.jobberJobId
      ? (
          await this.client.request<{
            job: { visits: { nodes: { id: string; isComplete: boolean }[]; pageInfo: { hasNextPage: boolean } } } | null;
          }>(organizationId, JOB_VISITS_QUERY, { id: task.jobberJobId })
        ).job
      : null;
    const onlyOpenVisit =
      job !== null &&
      !job.visits.pageInfo.hasNextPage &&
      job.visits.nodes.every((visit) => visit.id === visitId || visit.isComplete);
    if (task.jobberJobId && onlyOpenVisit) {
      const closed = await this.client.request<{ jobClose: JobberUserErrors }>(organizationId, JOB_CLOSE_MUTATION, {
        jobId: task.jobberJobId,
        input: { modifyIncompleteVisitsBy: 'DESTROY_ALL' },
      });
      this.assertNoUserErrors(closed.jobClose);
      return;
    }
    // Only a job, and it is gone or holds other work; or a visit Jobber no longer
    // lists on a job that does. Asking for it again would only be refused.
    const listedWhole = job !== null && !job.visits.pageInfo.hasNextPage;
    if (!visitId || (listedWhole && !job.visits.nodes.some((visit) => visit.id === visitId))) {
      this.logger.warn({
        event: 'jobber_cancel_nothing_to_remove',
        organizationId,
        jobberVisitId: visitId,
        jobberJobId: task.jobberJobId,
        reason: job ? 'OTHER_WORK_ON_JOB' : 'JOB_NOT_IN_JOBBER',
      });
      return;
    }
    const deleted = await this.client.request<{ visitDelete: JobberUserErrors }>(organizationId, VISIT_DELETE_MUTATION, {
      visitIds: [visitId],
    });
    this.assertNoUserErrors(deleted.visitDelete);
  }

  /**
   * Moves a booked benefit-package visit to Jobber's Unscheduled list, on the
   * job it is already on (the office, 2026-10-15: "if we unschedule it from
   * console it should be unscheduled on jobber to same way").
   *
   * Jobber's API has no "unschedule": `visitEditSchedule` takes a day, not the
   * absence of one. So the job is given a visit with no day -- the mutation that
   * already puts the visits the planner could not place there -- and the dated
   * visit is deleted. In that order: a failure between the two leaves the work
   * on the job twice for a few minutes rather than not at all, and the retry
   * finishes what is left. The new visit is on the stop by then, and the dated
   * one is deleted only while Jobber still lists it.
   *
   * The new visit has nobody on it, and no link to an inspection: there is no
   * inspection until the visit is given a day again.
   */
  private async unscheduleVisit(
    organizationId: string,
    task: { id: string; tbpStopId: string; jobberVisitId: string | null; jobberJobId: string | null },
  ) {
    const dated = task.jobberVisitId;
    const jobId = task.jobberJobId;
    if (!dated || !jobId)
      throw new JobberError('This change has no Jobber visit to unschedule.', 'JOBBER_TASK_MISSING_VISIT', 500);
    const stop = await this.prisma.tbpQuarterPlanStop.findFirst({
      where: { id: task.tbpStopId, organizationId },
      select: { jobberVisitId: true, visitTitle: true, visitDetails: true },
    });
    if (!stop?.visitTitle) throw new JobberError('This visit has nothing to book from.', 'JOBBER_TBP_STOP_MISSING', 500);

    // The visit with no day, unless an earlier attempt -- or the office in
    // Jobber, scheduling it since -- already gave the stop one.
    if (!stop.jobberVisitId || stop.jobberVisitId === dated) {
      const visitId = await this.makeVisitOnce(organizationId, task.id, jobId, {
        title: stop.visitTitle,
        instructions: stop.visitDetails,
      });
      await this.prisma.tbpQuarterPlanStop.update({
        where: { id: task.tbpStopId },
        data: { jobberVisitId: visitId, jobberJobId: jobId },
      });
    }

    const job = (
      await this.client.request<{
        job: { visits: { nodes: { id: string; isComplete: boolean }[]; pageInfo: { hasNextPage: boolean } } } | null;
      }>(organizationId, JOB_VISITS_QUERY, { id: jobId })
    ).job;
    const listed = job?.visits.nodes.find((visit) => visit.id === dated);
    // Gone from Jobber already -- deleted there by somebody -- or done there
    // since, which is a record and not this console's to delete.
    if ((!listed && job && !job.visits.pageInfo.hasNextPage) || listed?.isComplete) {
      this.logger.warn({
        event: 'jobber_unschedule_left_dated_visit',
        organizationId,
        tbpStopId: task.tbpStopId,
        jobberVisitId: dated,
        reason: listed?.isComplete ? 'COMPLETE_IN_JOBBER' : 'NOT_IN_JOBBER',
      });
      return;
    }
    const deleted = await this.client.request<{ visitDelete: JobberUserErrors }>(organizationId, VISIT_DELETE_MUTATION, {
      visitIds: [dated],
    });
    this.assertNoUserErrors(deleted.visitDelete);
  }

  /**
   * Records the visit we just made as one this system already owns.
   *
   * The `JobberVisitImport` row is the important half. Without it the next
   * sync sees a visit it has never met, types it `AC_FILTER_DELIVERY` from its
   * title — which is in `TYPES_NOT_SYNCED` — and either skips it or, worse,
   * creates a second inspection for work that already has one. An `IMPORTED`
   * row carrying the inspection id routes it straight to `applyChanges`.
   */
  private async claimVisit(
    organizationId: string,
    taskId: string,
    inspectionId: string,
    jobberVisitId: string,
    jobberJobId: string,
  ) {
    await this.prisma.$transaction(async (tx) => {
      await tx.jobberOutboundTask.update({
        where: { id: taskId },
        data: { jobberVisitId, jobberJobId },
      });
      await tx.inspection.update({
        where: { id: inspectionId },
        data: { jobberVisitId, jobberJobId, source: InspectionSource.JOBBER },
      });
      await tx.jobberVisitImport.upsert({
        where: { organizationId_jobberVisitId: { organizationId, jobberVisitId } },
        create: {
          organizationId,
          jobberVisitId,
          jobberJobId,
          status: JobberVisitImportStatus.IMPORTED,
          inspectionId,
          attempts: 0,
        },
        update: { status: JobberVisitImportStatus.IMPORTED, inspectionId, jobberJobId },
      });
    });
  }

  /**
   * Jobber reports business-rule rejections inside a successful response.
   *
   * Treating a 200 with a populated `userErrors` as success is how a push
   * silently does nothing while the task is marked SENT and nobody looks again.
   */
  private assertNoUserErrors(payload: JobberUserErrors | null | undefined) {
    if (!payload?.userErrors?.length) return;
    throw new JobberError('Jobber rejected the update.', 'JOBBER_USER_ERROR', 422);
  }

  /**
   * A share link for the finished report, reusing a live one where possible.
   *
   * Minting a new token on every attempt would leave a trail of valid bearer
   * links to a tenant's home whenever a retry ran, so an unexpired, unrevoked
   * share is reused and a new one is only created when there is none.
   *
   * Returns null when the task has no owner: a share row requires a creator,
   * and attributing one to nobody would make an unauditable link.
   */
  private async reportLink(
    organizationId: string,
    inspectionId: string,
    createdById: string | null,
  ) {
    if (!createdById) return null;
    const existing = await this.prisma.inspectionReportShare.findFirst({
      where: {
        inspectionId,
        organizationId,
        // Somebody's hour with the report, never the link Jobber is given.
        preview: false,
        revokedAt: null,
        expiresAt: { gt: new Date(Date.now() + 24 * 60 * 60 * 1_000) },
      },
      orderBy: { expiresAt: 'desc' },
      select: { token: true },
    });
    const token = existing?.token ?? randomBytes(32).toString('base64url');
    if (!existing)
      await this.prisma.inspectionReportShare.create({
        data: {
          organizationId,
          inspectionId,
          createdById,
          token,
          expiresAt: new Date(Date.now() + SHARE_LIFETIME_DAYS * 24 * 60 * 60 * 1_000),
        },
      });
    const origin = (process.env.WEB_APP_ORIGIN ?? 'http://localhost:5454').replace(/\/$/, '');
    return `${origin}/report/${token}`;
  }
}
