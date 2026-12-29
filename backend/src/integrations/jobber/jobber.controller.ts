/* DTO classes and guards are runtime imports required by Nest metadata. */
/* eslint-disable @typescript-eslint/consistent-type-imports */
import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  Req,
  StreamableFile,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiExcludeEndpoint, ApiTags } from '@nestjs/swagger';

import {
  ApiAuthGuard,
  PermissionsGuard,
  RequirePermissions,
  type AuthenticatedRequest,
} from '../../common/auth';
import { JobberClient } from './jobber.client';
import { JobberDayActionsService } from './jobber-day-actions.service';
import { isVisitChangeKind, JobberVisitChangeService } from './jobber-visit-change.service';
import { JobberVisitDetailsService } from './jobber-visit-details.service';
import { JobberDayService } from './jobber-day.service';
import { JobberUnscheduledService } from './jobber-unscheduled.service';
import { JobberClientService } from './jobber-client.service';
import { JobberJobService } from './jobber-job.service';
import { JobberSchemaCheckService } from './jobber-schema-check.service';
import { JobberTaskService } from './jobber-task.service';
import { JobberMirrorService } from './jobber-mirror.service';
import { JobberMismatchCheckService } from './jobber-mismatch-check.service';
import {
  JobberDayInspectionActionDto,
  JobberDayPushDto,
  JobberDayVisitActionDto,
  JobberIgnoreLinkDto,
  JobberLinkPropertyDto,
  JobberLinkQueueQueryDto,
  JobberSyncWindowDto,
  JobberVisitImportQueryDto,
} from './jobber.dto';
import { ApplicationError } from '../../common/errors';
import { JobberError } from './jobber.errors';
import { JobberMappingService } from './jobber.mapping.service';
import { JobberOAuthService } from './jobber.oauth.service';
import { JobberService } from './jobber.service';
import { ScheduleItemService } from './schedule-item.service';
import { JobberJobVisitsService } from './jobber-job-visits.service';
import { ScheduleJobberJobService } from './schedule-jobber-job.service';
import { ScheduleJobberRequestService } from './schedule-jobber-request.service';
import { JobberOutboundWorker } from '../../workers/jobber-sync/jobber-outbound.worker';
import { JobberSyncWorker } from '../../workers/jobber-sync/jobber-sync.worker';

@ApiTags('Jobber integration')
@ApiBearerAuth()
@UseGuards(ApiAuthGuard, PermissionsGuard)
@Controller(['integrations/jobber', 'admin/integrations/jobber'])
export class JobberIntegrationController {
  constructor(
    private readonly service: JobberService,
    private readonly oauth: JobberOAuthService,
    private readonly client: JobberClient,
    private readonly mapping: JobberMappingService,
    private readonly sync: JobberSyncWorker,
    private readonly outbound: JobberOutboundWorker,
    private readonly days: JobberDayService,
    private readonly unscheduledVisits: JobberUnscheduledService,
    private readonly dayActions: JobberDayActionsService,
    private readonly mirror: JobberMirrorService,
    private readonly visitDetails: JobberVisitDetailsService,
    private readonly visitChanges: JobberVisitChangeService,
    private readonly scheduleItems: ScheduleItemService,
    private readonly jobs: JobberJobService,
    private readonly clients: JobberClientService,
    private readonly schemaCheck: JobberSchemaCheckService,
    private readonly scheduleJobs: ScheduleJobberJobService,
    private readonly scheduleRequests: ScheduleJobberRequestService,
    private readonly mismatchChecks: JobberMismatchCheckService,
    private readonly jobVisits: JobberJobVisitsService,
    private readonly jobberTasks: JobberTaskService,
  ) {}

  /**
   * One Texas day, the console's inspections beside the Jobber visits the sync
   * last saved: what matches and what does not (console-development).
   *
   * `inspections:read`, not `integrations:read`: it is the office's view of
   * the day's work, and it reads only what the sync already stored -- no call
   * to Jobber, so nobody can spend the account's rate limit or a token here.
   */
  @Get('day')
  @RequirePermissions('inspections:read')
  day(@Req() request: AuthenticatedRequest, @Query('date') date?: string) {
    return this.days.day(request.user.organizationId, date);
  }

  /**
   * Jobber's Unscheduled list (2026-12-10): every visit with no day, and who
   * is on it. From the copies of Jobber's visits this app already holds, as
   * the day is: no call to Jobber, nothing changed.
   */
  @Get('unscheduled')
  @RequirePermissions('inspections:read')
  unscheduled(@Req() request: AuthenticatedRequest) {
    return this.unscheduledVisits.list(request.user.organizationId);
  }

  /**
   * One visit's "Visit details", as Jobber's window shows them (2026-11-25).
   * Unlike the day, this reads Jobber -- once an open, a visit kept five
   * minutes, an organization capped a day (JobberVisitDetailsService) -- and
   * writes nothing.
   */
  @Get('day/visits/:jobberVisitId/details')
  @RequirePermissions('inspections:read')
  visitDetailsOf(@Req() request: AuthenticatedRequest, @Param('jobberVisitId') jobberVisitId: string) {
    return this.visitDetails.details(request.user.organizationId, jobberVisitId);
  }

  /*
   * Jobber's jobs as pages of this app (2026-12-02). Read-only, and
   * `inspections:read` as the day is: they are the office's view of the work.
   * The list reads only what the sync stored -- no call to Jobber. One job's
   * page reads Jobber, kept five minutes and held to a daily ceiling, and only
   * for a job the sync has a visit of for this organization. The id is a
   * query value, not a path part: Jobber's ids can hold a slash.
   */

  @Get('jobs')
  @RequirePermissions('inspections:read')
  jobList(@Req() request: AuthenticatedRequest, @Query('search') search?: string, @Query('page') page?: string) {
    return this.jobs.list(request.user.organizationId, { search, page });
  }

  @Get('jobs/details')
  @RequirePermissions('inspections:read')
  jobDetails(@Req() request: AuthenticatedRequest, @Query('id') id?: string) {
    if (!id || id.length > 200) throw new ApplicationError(400, 'JOBBER_JOB_ID_REQUIRED', 'Say which job.');
    return this.jobs.details(request.user.organizationId, id);
  }

  /**
   * "+ Add Single Visit / Add Multiple Visits" on a job's page here
   * (2026-12-10): sent to Jobber at once, as New job's visit is, under the same
   * switches and the same permission. See JobberJobVisitsService.
   */
  @Post('jobs/visits')
  @RequirePermissions('inspections:manage')
  addJobVisits(@Req() request: AuthenticatedRequest, @Query('id') id: string | undefined, @Body() body: Record<string, unknown>) {
    if (!id || id.length > 200) throw new ApplicationError(400, 'JOBBER_JOB_ID_REQUIRED', 'Say which job.');
    return this.jobVisits.add(request.user, id, body);
  }

  /**
   * One Jobber client as a page here (2026-12-04), laid out as Jobber's own.
   * Read-only, and only for a client this organization already holds a visit,
   * a property or an invoice of. Its name, contacts and notes are read from
   * Jobber, kept five minutes and held to a daily ceiling; the rest is this
   * app's own copies. The id is a query value, as a job's is.
   */
  @Get('schema-check')
  @RequirePermissions('inspections:read')
  schema(@Req() request: AuthenticatedRequest) {
    // What Jobber's schema has for the names this app guessed at. Introspection only: no record read, nothing changed.
    // The names of a provider's fields are not this organization's data, so whoever reads the Schedule may read them.
    return this.schemaCheck.check(request.user.organizationId);
  }

  @Get('clients/details')
  @RequirePermissions('inspections:read')
  clientDetails(@Req() request: AuthenticatedRequest, @Query('id') id?: string) {
    if (!id || id.length > 200) throw new ApplicationError(400, 'JOBBER_CLIENT_ID_REQUIRED', 'Say which client.');
    return this.clients.details(request.user.organizationId, id);
  }

  /** The clients linked to one property here, for its own page (2026-12-16). Reads this app only. */
  @Get('clients/for-property/:buildingId')
  @RequirePermissions('inspections:read')
  clientsForProperty(@Req() request: AuthenticatedRequest, @Param('buildingId', ParseUUIDPipe) buildingId: string) {
    return this.clients.forProperty(request.user.organizationId, buildingId);
  }

  /*
   * The Schedule's visit windows (2026-12-01): the team, the schedule, the
   * title and instructions, done, deleted. Each is the whole new value for one
   * visit of this organization, audited, and goes where JOBBER_SCHEDULE_EDITS
   * says -- nowhere while it is off, here only in `test`, here and to Jobber's
   * queue in `live`. None calls Jobber. See JobberVisitChangeService.
   */

  /** Who can be put on a visit: the people Jobber has had on one lately. No call to Jobber. */
  @Get('day/people')
  @RequirePermissions('inspections:read')
  dayPeople(@Req() request: AuthenticatedRequest) {
    return this.visitChanges.peopleWithTechnicians(request.user.organizationId);
  }

  /** One visit as the Edit visit window opens on it, the office's changes laid over Jobber's copy. */
  @Get('day/visits/:jobberVisitId/editable')
  @RequirePermissions('inspections:read')
  visitEditable(@Req() request: AuthenticatedRequest, @Param('jobberVisitId') jobberVisitId: string) {
    return this.visitChanges.editable(request.user.organizationId, jobberVisitId);
  }

  @Put('day/visits/:jobberVisitId/team')
  @RequirePermissions('inspections:manage')
  visitTeam(
    @Req() request: AuthenticatedRequest,
    @Param('jobberVisitId') jobberVisitId: string,
    @Body() body: Record<string, unknown>,
  ) {
    return this.visitChanges.request(request.user, jobberVisitId, 'TEAM', body);
  }

  @Put('day/visits/:jobberVisitId/schedule')
  @RequirePermissions('inspections:manage')
  visitSchedule(
    @Req() request: AuthenticatedRequest,
    @Param('jobberVisitId') jobberVisitId: string,
    @Body() body: Record<string, unknown>,
  ) {
    return this.visitChanges.request(request.user, jobberVisitId, 'SCHEDULE', body);
  }

  @Put('day/visits/:jobberVisitId/details')
  @RequirePermissions('inspections:manage')
  visitText(
    @Req() request: AuthenticatedRequest,
    @Param('jobberVisitId') jobberVisitId: string,
    @Body() body: Record<string, unknown>,
  ) {
    return this.visitChanges.request(request.user, jobberVisitId, 'DETAILS', body);
  }

  @Post('day/visits/:jobberVisitId/complete')
  @HttpCode(200)
  @RequirePermissions('inspections:manage')
  visitComplete(
    @Req() request: AuthenticatedRequest,
    @Param('jobberVisitId') jobberVisitId: string,
    @Body() body: Record<string, unknown>,
  ) {
    return this.visitChanges.request(request.user, jobberVisitId, 'COMPLETE', body);
  }

  /**
   * A card dragged up or down a person's Anytime list (2026-12-04): the new
   * place of each visit that moved, saved together. No call to Jobber.
   */
  @Put('day/order')
  @RequirePermissions('inspections:manage')
  dayOrder(@Req() request: AuthenticatedRequest, @Body() body: Record<string, unknown>) {
    return this.visitChanges.reorder(request.user, body);
  }

  /** Refused for a visit that is an inspection here: that is cancelled from its own page. */
  @Delete('day/visits/:jobberVisitId')
  @RequirePermissions('inspections:manage')
  visitDelete(@Req() request: AuthenticatedRequest, @Param('jobberVisitId') jobberVisitId: string) {
    return this.visitChanges.request(request.user, jobberVisitId, 'DELETE', {});
  }

  /** A change Jobber refused, queued again. */
  @Post('day/visits/:jobberVisitId/changes/:kind/retry')
  @HttpCode(200)
  @RequirePermissions('inspections:manage')
  visitChangeRetry(
    @Req() request: AuthenticatedRequest,
    @Param('jobberVisitId') jobberVisitId: string,
    @Param('kind') kind: string,
  ) {
    return this.visitChanges.retry(request.user, jobberVisitId, this.changeKind(kind));
  }

  /** "Use Jobber's": the office's change taken back. */
  @Delete('day/visits/:jobberVisitId/changes/:kind')
  @RequirePermissions('inspections:manage')
  visitChangeWithdraw(
    @Req() request: AuthenticatedRequest,
    @Param('jobberVisitId') jobberVisitId: string,
    @Param('kind') kind: string,
  ) {
    return this.visitChanges.withdraw(request.user, jobberVisitId, this.changeKind(kind));
  }

  private changeKind(value: string) {
    const kind = value.toUpperCase();
    if (!isVisitChangeKind(kind))
      throw new ApplicationError(404, 'JOBBER_VISIT_CHANGE_KIND_UNKNOWN', 'There is no such kind of change.');
    return kind;
  }

  /*
   * Tasks and events made on the Schedule (2026-12-01), as Jobber's calendar
   * has them. The app's own records of this organization, audited; none is a
   * Jobber visit and none calls Jobber. Refused while JOBBER_SCHEDULE_EDITS is
   * off. See ScheduleItemService.
   */

  /** Who a task can be given to: the active technicians, by name. */
  @Get('day/assignees')
  @RequirePermissions('inspections:read')
  dayAssignees(@Req() request: AuthenticatedRequest) {
    return this.scheduleItems.assignees(request.user.organizationId);
  }

  /** The supply stores a task can be at (2026-12-29): this app's own list. */
  @Get('day/stores')
  @RequirePermissions('inspections:read')
  dayStores(@Req() request: AuthenticatedRequest) {
    return this.scheduleItems.stores(request.user.organizationId);
  }

  @Post('day/items')
  @RequirePermissions('inspections:manage')
  createScheduleItem(@Req() request: AuthenticatedRequest, @Body() body: Record<string, unknown>) {
    return this.scheduleItems.create(request.user, body);
  }

  @Post('day/items/:id/complete')
  @HttpCode(200)
  @RequirePermissions('inspections:manage')
  completeScheduleItem(
    @Req() request: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: Record<string, unknown>,
  ) {
    return this.scheduleItems.complete(request.user, id, body);
  }

  @Post('day/items/:id/move')
  @HttpCode(200)
  @RequirePermissions('inspections:manage')
  moveScheduleItem(
    @Req() request: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: Record<string, unknown>,
  ) {
    return this.scheduleItems.move(request.user, id, body);
  }

  @Delete('day/items/:id')
  @RequirePermissions('inspections:manage')
  deleteScheduleItem(@Req() request: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string) {
    return this.scheduleItems.remove(request.user, id);
  }

  /**
   * Completed ticked or unticked on one of Jobber's own tasks (2026-12-21):
   * sent to Jobber on the click, audited. The task's id is in the body, as a
   * job's is a query value: Jobber's ids are not made for a path.
   */
  @Post('day/tasks/complete')
  @HttpCode(200)
  @RequirePermissions('inspections:manage')
  completeJobberTask(@Req() request: AuthenticatedRequest, @Body() body: Record<string, unknown>) {
    return this.jobberTasks.complete(request.user, body);
  }

  /** A photograph of a task's work, taken on the phone of whoever it is for (2026-12-08). */
  @Get('day/items/:id/photos/:photoId/content')
  @Header('Cache-Control', 'private, no-store')
  @RequirePermissions('inspections:read')
  async scheduleItemPhoto(
    @Req() request: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('photoId', ParseUUIDPipe) photoId: string,
  ) {
    const file = await this.scheduleItems.photoContent(request.user, id, photoId);
    return new StreamableFile(file.bytes, { type: file.mimeType, disposition: `inline; filename="${file.fileName}"` });
  }

  /*
   * A job made in Jobber from the Schedule's small window (2026-12-02). The
   * list reads Jobber's Products & Services, at most once in ten minutes an
   * organization; Save calls Jobber, once a press, and only while the
   * Schedule's switch is `live` with booking on. See ScheduleJobberJobService.
   */

  /** Jobber's Add Line Item list, and whether Save can send now. */
  @Get('day/line-items')
  @RequirePermissions('inspections:manage')
  dayLineItems(@Req() request: AuthenticatedRequest) {
    return this.scheduleJobs.catalog(request.user.organizationId);
  }

  @Post('day/jobs')
  @RequirePermissions('inspections:manage')
  createJobberJob(@Req() request: AuthenticatedRequest, @Body() body: Record<string, unknown>) {
    return this.scheduleJobs.create(request.user, body);
  }

  /**
   * A request made in Jobber from the same window (2026-12-02): one call to
   * Jobber a press of Save, under the same switches as a job. See
   * ScheduleJobberRequestService.
   */
  @Post('day/requests')
  @RequirePermissions('inspections:manage')
  createJobberRequest(@Req() request: AuthenticatedRequest, @Body() body: Record<string, unknown>) {
    return this.scheduleRequests.create(request.user, body);
  }

  /*
   * What the office can do about a difference on the day. Each reuses the
   * integration's own queue or sync, is refused unless the inspection is in a
   * state where it makes sense, and is audited. See JobberDayActionsService.
   */

  /** Our time (and technician, if asked) to Jobber. Refused while pushes are off. */
  @Post('day/push')
  @HttpCode(200)
  @RequirePermissions('inspections:manage')
  dayPush(@Req() request: AuthenticatedRequest, @Body() body: JobberDayPushDto) {
    return this.dayActions.push(request.user, body.inspectionId, body.technician === true);
  }

  /** Jobber's version wins: our queued edit withdrawn, the visit read again. */
  @Post('day/take-jobber')
  @HttpCode(200)
  @RequirePermissions('inspections:manage')
  dayTakeJobber(@Req() request: AuthenticatedRequest, @Body() body: JobberDayInspectionActionDto) {
    return this.dayActions.takeJobber(request.user, body.inspectionId);
  }

  /** A Jobber-only visit read again through the sync's own rules. */
  @Post('day/create-inspection')
  @HttpCode(200)
  @RequirePermissions('inspections:manage')
  dayCreateInspection(@Req() request: AuthenticatedRequest, @Body() body: JobberDayVisitActionDto) {
    return this.dayActions.createFromVisit(request.user, body.jobberVisitId);
  }

  /** A cancellation made here, sent to Jobber. Refused while pushes are off. */
  @Post('day/cancel-in-jobber')
  @HttpCode(200)
  @RequirePermissions('inspections:manage')
  dayCancelInJobber(@Req() request: AuthenticatedRequest, @Body() body: JobberDayInspectionActionDto) {
    return this.dayActions.cancelInJobber(request.user, body.inspectionId);
  }

  /** A visit finished here, completed in Jobber: queued, or retried if it gave up. */
  @Post('day/complete-in-jobber')
  @HttpCode(200)
  @RequirePermissions('inspections:finalize')
  dayCompleteInJobber(@Req() request: AuthenticatedRequest, @Body() body: JobberDayInspectionActionDto) {
    return this.dayActions.completeInJobber(request.user, body.inspectionId);
  }

  /**
   * The last daily check that work here and in Jobber agree (2026-12-04), or
   * `check: null` before the first. One stored row: nothing is read again.
   */
  @Get('mismatches')
  @RequirePermissions('inspections:read')
  async mismatches(@Req() request: AuthenticatedRequest) {
    return { check: await this.mismatchChecks.latest(request.user.organizationId) };
  }

  /**
   * The same check, now: after the office has put something right. Reads what
   * the sync stored, like the Day view -- no call to Jobber, nothing billed --
   * and a second press within a minute answers with the first.
   */
  @Post('mismatches/check')
  @HttpCode(200)
  @RequirePermissions('inspections:manage')
  async checkMismatches(@Req() request: AuthenticatedRequest) {
    return { check: await this.mismatchChecks.run(request.user.organizationId, 'CONSOLE') };
  }

  /** What the console shows on the integrations page. Never returns tokens. */
  @Get('connection')
  @RequirePermissions('integrations:read')
  connection(@Req() request: AuthenticatedRequest) {
    return this.service.describeConnection(request.user.organizationId);
  }

  /**
   * Starts consent. Returns the URL rather than redirecting, because the caller
   * is the console's fetch layer — a 302 here would be followed by the fetch
   * and land Jobber's login page inside an XHR response.
   */
  @Post('oauth/authorize')
  @HttpCode(200)
  @RequirePermissions('integrations:manage')
  authorize(@Req() request: AuthenticatedRequest) {
    return {
      authorizationUrl: this.oauth.buildAuthorizationUrl({
        organizationId: request.user.organizationId,
        userId: request.user.id,
      }),
    };
  }

  @Post('disconnect')
  @HttpCode(200)
  @RequirePermissions('integrations:manage')
  async disconnect(@Req() request: AuthenticatedRequest) {
    return this.service.disconnect(request.user.organizationId);
  }

  /**
   * Runs the pull now, for the caller's own organization.
   *
   * Scoped to `request.user.organizationId` rather than taking one, so this
   * cannot be pointed at another tenant's calendar. Awaited rather than queued:
   * an administrator pressing sync wants the counts, and the run is bounded by
   * the window and the page cap.
   */
  @Post('sync')
  @HttpCode(200)
  @RequirePermissions('integrations:manage')
  async runSync(@Req() request: AuthenticatedRequest, @Body() body: JobberSyncWindowDto) {
    // A named slice of the past, or the rolling week. Both days or neither: a
    // half-given window would silently read as the default and pull nothing of
    // what was asked for.
    const over =
      body.startAfter && body.startBefore
        ? { startAfter: `${body.startAfter}T00:00:00.000Z`, startBefore: `${body.startBefore}T23:59:59.999Z` }
        : undefined;
    if (Boolean(body.startAfter) !== Boolean(body.startBefore))
      throw new ApplicationError(422, 'INCOMPLETE_WINDOW', 'Give both the first and the last day, or neither.');
    const pulled = await this.sync.run(request.user.organizationId, over);
    /**
     * Drains the outbox too, and the reason is not convenience.
     *
     * The outbound worker otherwise runs only on the scheduler tick, and the
     * scheduler is off until JOBBER_SYNC_ENABLED is set. That left completions
     * enqueued at sign-off with nothing on any path that would ever send them.
     *
     * Failures here do not fail the pull: each is already recorded on its own
     * task, with backoff, and reporting a successful read as a failed sync
     * would be the wrong answer to the question the button asked.
     */
    const pushed = await this.outbound
      .run(request.user.organizationId)
      .catch(() => ({ processed: 0, sent: 0, failed: 0, abandoned: 0 }));
    return { ...pulled, pushed };
  }

  /**
   * Jobber properties nobody has been able to tie to one of ours.
   *
   * This is the queue the whole mapping layer exists to produce: until a row
   * here is resolved, every visit at that property is held rather than guessed
   * at.
   */
  @Get('property-links/queue')
  @RequirePermissions('integrations:read')
  queue(@Req() request: AuthenticatedRequest, @Query() query: JobberLinkQueueQueryDto) {
    return this.mapping.queue(request.user, query.limit ?? 50);
  }

  /**
   * People Jobber assigns work to who cannot be assigned here.
   *
   * A queue rather than a provisioner: creating the account stays a person's
   * decision, because Jobber's user list would otherwise decide who can sign
   * into this console. See `assigneeQueue`.
   */
  @Get('assignee-queue')
  @RequirePermissions('integrations:read')
  assignees(@Req() request: AuthenticatedRequest, @Query() query: JobberLinkQueueQueryDto) {
    return this.mapping.assigneeQueue(request.user, query.limit ?? 50);
  }

  /** Visits that did not become inspections, and why. */
  @Get('visit-imports')
  @RequirePermissions('integrations:read')
  visitImports(@Req() request: AuthenticatedRequest, @Query() query: JobberVisitImportQueryDto) {
    return this.mapping.visitImports(request.user, {
      status: query.status as never,
      limit: query.limit,
    });
  }

  /** How complete the read-only copy of Jobber is, per kind (2026-11-24). */
  @Get('mirror')
  @RequirePermissions('integrations:read')
  mirrorStatus(@Req() request: AuthenticatedRequest) {
    return this.mirror.status(request.user);
  }

  @Post('property-links/:linkId/link')
  @HttpCode(200)
  @RequirePermissions('integrations:manage')
  link(
    @Req() request: AuthenticatedRequest,
    @Param('linkId', ParseUUIDPipe) linkId: string,
    @Body() body: JobberLinkPropertyDto,
  ) {
    return this.mapping.link(request.user, linkId, body);
  }

  @Post('property-links/:linkId/ignore')
  @HttpCode(200)
  @RequirePermissions('integrations:manage')
  ignore(
    @Req() request: AuthenticatedRequest,
    @Param('linkId', ParseUUIDPipe) linkId: string,
    @Body() body: JobberIgnoreLinkDto,
  ) {
    return this.mapping.ignore(request.user, linkId, body.reason);
  }
}

/**
 * The OAuth callback, reached by a browser redirect from Jobber.
 *
 * Deliberately unguarded: the caller is the admin's browser following Jobber's
 * redirect, carrying no session and no API key. What authorizes it is the
 * sealed `state` parameter, which only this backend can have produced — see
 * JobberOAuthService.
 */
@ApiTags('Jobber integration')
@Controller('integrations/jobber/oauth')
export class JobberOAuthCallbackController {
  constructor(private readonly service: JobberService) {}

  @Get('callback')
  @ApiExcludeEndpoint()
  @Header('content-type', 'text/html; charset=utf-8')
  @Header('cache-control', 'no-store')
  // Jobber's redirect puts the authorization code in the query string, which
  // browsers keep in history and referrers. Telling the page not to send a
  // referrer keeps the code from leaking to anything it links to.
  @Header('referrer-policy', 'no-referrer')
  async callback(
    @Query('code') code?: string,
    @Query('state') state?: string,
    @Query('error') error?: string,
  ) {
    if (error) return page('Jobber authorization was cancelled.', 'You can close this tab.');
    if (!code) return page('Jobber did not return an authorization code.', 'Start the connection again from the console.');
    try {
      const account = await this.service.completeAuthorization({ code, state });
      return page(
        'Jobber is connected.',
        `Scheduling will sync from ${escapeHtml(account.name)}. You can close this tab.`,
      );
    } catch (caught) {
      // Only our own sanitized message is rendered. Jobber's error bodies echo
      // the request, which on the token endpoint carries the client secret.
      const message =
        caught instanceof JobberError ? caught.message : 'The Jobber connection could not be completed.';
      return page('Jobber was not connected.', escapeHtml(message));
    }
  }
}

const escapeHtml = (value: string) =>
  value.replace(
    /[&<>"']/g,
    (character) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character] ?? character,
  );

/** A terminal page for a tab the admin is about to close. No styling worth a stylesheet. */
const page = (title: string, detail: string) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)}</title></head><body style="font:16px/1.5 system-ui,sans-serif;max-width:34rem;margin:4rem auto;padding:0 1.5rem"><h1 style="font-size:1.25rem;margin:0 0 .5rem">${escapeHtml(title)}</h1><p style="margin:0;color:#555">${detail}</p></body></html>`;
