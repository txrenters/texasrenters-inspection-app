/* DTO classes and guards are runtime imports required by Nest metadata. */
import { Body, Controller, Get, HttpCode, Inject, Param, ParseUUIDPipe, Post, Put, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { ArrayMaxSize, IsArray, IsBoolean, IsOptional, IsUUID, Matches } from 'class-validator';

import {
  ApiAuthGuard,
  PermissionsGuard,
  RequirePermissions,
  type AuthenticatedRequest,
} from '../common/auth';
import { TechnicianScopeSheetService } from './technician-scope-sheet';
import { WorkOrderCrewService } from './work-order-crew';
import { WorkOrderDoneReaderService } from './work-order-done-reader';
import { WorkOrderSuggestionAssignService } from './work-order-suggestion-assign.service';
import { WorkOrderSuggestionsService } from './work-order-suggestions.service';
import { autoAssignLive, autoAssignMode, WorkOrderTriageService } from './work-order-triage.service';

export class ImportScopeSheetDto {
  /** False, or left out, only says what an import would do. */
  @IsOptional() @IsBoolean() apply?: boolean;
}

export class SetWorkOrderCrewDto {
  /** Everyone the matcher may pick. Empty goes back to every active technician. */
  @IsArray() @ArrayMaxSize(200) @IsUUID('4', { each: true }) technicianIds!: string[];
}

export class PlaceWaitingWorkOrderDto {
  /** Whose column it was dropped on. */
  @IsUUID('4') technicianId!: string;
  /** The Texas day it was dropped on, `YYYY-MM-DD`. */
  @Matches(/^\d{4}-\d{2}-\d{2}$/) date!: string;
}

/**
 * Matching work orders to technicians by skill, from the console's Work
 * orders page: whether it is live or a trial, loading the office's Scope of
 * Work sheet, and matching the work orders already waiting.
 *
 * Behind `technicians:skills`, the grant that decides who is qualified for
 * what -- these decide the same thing.
 */
@ApiTags('Administrator application')
@ApiBearerAuth()
@UseGuards(ApiAuthGuard, PermissionsGuard)
@Controller('admin/work-order-matching')
export class WorkOrderMatchingController {
  constructor(
    @Inject(TechnicianScopeSheetService) private readonly sheet: TechnicianScopeSheetService,
    @Inject(WorkOrderTriageService) private readonly triage: WorkOrderTriageService,
    @Inject(WorkOrderCrewService) private readonly crew: WorkOrderCrewService,
    @Inject(WorkOrderSuggestionsService) private readonly suggested: WorkOrderSuggestionsService,
    @Inject(WorkOrderSuggestionAssignService) private readonly suggestionAssign: WorkOrderSuggestionAssignService,
    @Inject(WorkOrderDoneReaderService) private readonly doneReader: WorkOrderDoneReaderService,
  ) {}

  @Get('crew')
  @RequirePermissions('technicians:skills')
  crewList(@Req() request: AuthenticatedRequest) {
    return this.crew.list(request.user);
  }

  @Put('crew')
  @RequirePermissions('technicians:skills')
  setCrew(@Req() request: AuthenticatedRequest, @Body() body: SetWorkOrderCrewDto) {
    return this.crew.set(request.user, body.technicianIds);
  }

  /**
   * Who the matcher would send to each work order nobody is on yet, for the
   * Schedule's "AI suggestions" card (2026-12-01). The stored readings only:
   * no AI is asked and nobody is assigned. `inspections:read`, as the
   * Schedule itself -- it is the office's view of work still to hand out.
   */
  @Get('suggestions')
  @RequirePermissions('inspections:read')
  suggestions(@Req() request: AuthenticatedRequest) {
    return this.suggested.list(request.user.organizationId);
  }

  /**
   * Assign on a suggestion's card in the Unscheduled panel (2026-12-10): the
   * work order gets the technician and the day suggested, here and on its
   * Jobber job's visit (2026-12-18). `inspections:assign`, as assigning by hand is;
   * who and which day are read here, never taken from the request.
   */
  @Post('suggestions/:inspectionId/assign')
  @HttpCode(200)
  @RequirePermissions('inspections:assign')
  assignSuggested(@Req() request: AuthenticatedRequest, @Param('inspectionId', new ParseUUIDPipe()) inspectionId: string) {
    return this.suggestionAssign.accept(request.user, inspectionId);
  }

  /**
   * A waiting work order's card dragged onto a technician's day on the
   * Schedule (2026-12-16): that technician, that day, here and on its Jobber
   * job's visit (2026-12-18). `inspections:assign`, as assigning by hand is.
   */
  @Post('waiting/:inspectionId/place')
  @HttpCode(200)
  @RequirePermissions('inspections:assign')
  placeWaiting(
    @Req() request: AuthenticatedRequest,
    @Param('inspectionId', new ParseUUIDPipe()) inspectionId: string,
    @Body() body: PlaceWaitingWorkOrderDto,
  ) {
    return this.suggestionAssign.place(request.user, inspectionId, body.technicianId, body.date);
  }

  /**
   * "Send to Jobber" on a work order that has a technician and a day here and
   * no visit in Jobber (2026-12-18): one assigned while assignments stayed in
   * this app, or one Jobber refused. Queues the send; the outbound worker
   * makes it, a tick later. No call to Jobber in the request.
   */
  @Post('waiting/:inspectionId/send-to-jobber')
  @HttpCode(200)
  @RequirePermissions('inspections:assign')
  sendToJobber(@Req() request: AuthenticatedRequest, @Param('inspectionId', new ParseUUIDPipe()) inspectionId: string) {
    return this.suggestionAssign.sendToJobber(request.user, inspectionId);
  }

  /**
   * "Read notes of waiting work orders" on the Work orders page (2026-12-10):
   * whether each one's notes or messages say the work was done. For those
   * whose last hand-off came before the reader; at most 100 a press, under its
   * daily ceiling, and one already read with the same text costs nothing.
   */
  @Post('done-readings/read-waiting')
  @HttpCode(200)
  @RequirePermissions('inspections:assign')
  readWaitingNotes(@Req() request: AuthenticatedRequest) {
    return this.doneReader.readWaiting(request.user);
  }

  /**
   * "Not done": the AI's reading that the notes say it is done is set aside,
   * and the work order waits again. Recorded in the audit log.
   */
  @Post('done-readings/:inspectionId/dismiss')
  @HttpCode(200)
  @RequirePermissions('inspections:assign')
  dismissDoneReading(@Req() request: AuthenticatedRequest, @Param('inspectionId', new ParseUUIDPipe()) inspectionId: string) {
    return this.doneReader.dismiss(request.user, inspectionId);
  }

  @Get()
  @RequirePermissions('technicians:skills')
  status() {
    return { live: autoAssignLive(), mode: autoAssignMode() };
  }

  @Post('import-skills')
  @HttpCode(200)
  @RequirePermissions('technicians:skills')
  importSkills(@Req() request: AuthenticatedRequest, @Body() body: ImportScopeSheetDto) {
    return this.sheet.import(request.user, body.apply === true);
  }

  @Post('check-open')
  @HttpCode(200)
  @RequirePermissions('technicians:skills')
  checkOpen(@Req() request: AuthenticatedRequest) {
    return this.triage.matchOpen(request.user);
  }
}
