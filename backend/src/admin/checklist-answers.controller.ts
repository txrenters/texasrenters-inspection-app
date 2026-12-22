import { Body, Controller, Get, Inject, Param, ParseUUIDPipe, Put, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';

import { ApiAuthGuard, PermissionsGuard, RequirePermissions, type AuthenticatedRequest } from '../common/auth';
import { ChecklistAnswersService } from './checklist-answers.service';

/**
 * A checklist filled in on a visit: read with the visit, saved by whoever may
 * change it. The body is validated by the service against the shared schema
 * and against the checklist's own lines.
 */
@ApiTags('Administrator application')
@ApiBearerAuth()
@UseGuards(ApiAuthGuard, PermissionsGuard)
@Controller('admin/inspections/:inspectionId/checklists/:checklistId')
export class ChecklistAnswersController {
  constructor(@Inject(ChecklistAnswersService) private readonly answers: ChecklistAnswersService) {}

  @Get()
  @RequirePermissions('inspections:read')
  read(
    @Req() request: AuthenticatedRequest,
    @Param('inspectionId', new ParseUUIDPipe()) inspectionId: string,
    @Param('checklistId', new ParseUUIDPipe()) checklistId: string,
  ) {
    return this.answers.read(request.user, inspectionId, checklistId);
  }

  @Put()
  @RequirePermissions('inspections:manage')
  save(
    @Req() request: AuthenticatedRequest,
    @Param('inspectionId', new ParseUUIDPipe()) inspectionId: string,
    @Param('checklistId', new ParseUUIDPipe()) checklistId: string,
    @Body() body: unknown,
  ) {
    return this.answers.save(request.user, inspectionId, checklistId, body);
  }
}
