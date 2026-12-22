import { Body, Controller, Get, Inject, Param, ParseUUIDPipe, Put, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';

import { ApiAuthGuard, PermissionsGuard, RequirePermissions, type AuthenticatedRequest } from '../common/auth';
import { VisitReminderService } from './visit-reminder.service';

/**
 * The team reminder of a visit only this app has. Read with the visit;
 * written by whoever may edit it. The body is validated by the service
 * against the shared schema, so it is taken here as it came.
 */
@ApiTags('Administrator application')
@ApiBearerAuth()
@UseGuards(ApiAuthGuard, PermissionsGuard)
@Controller('admin/inspections/:inspectionId/visit-reminder')
export class VisitReminderController {
  constructor(@Inject(VisitReminderService) private readonly reminders: VisitReminderService) {}

  @Get()
  @RequirePermissions('inspections:read')
  read(@Req() request: AuthenticatedRequest, @Param('inspectionId', new ParseUUIDPipe()) inspectionId: string) {
    return this.reminders.read(request.user, inspectionId);
  }

  @Put()
  @RequirePermissions('inspections:manage')
  save(
    @Req() request: AuthenticatedRequest,
    @Param('inspectionId', new ParseUUIDPipe()) inspectionId: string,
    @Body() body: unknown,
  ) {
    return this.reminders.save(request.user, inspectionId, body);
  }
}
