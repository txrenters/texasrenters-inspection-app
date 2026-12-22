import { Body, Controller, Delete, Get, Inject, Param, ParseUUIDPipe, Post, Put, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';

import { ApiAuthGuard, PermissionsGuard, RequirePermissions, type AuthenticatedRequest } from '../common/auth';
import { ChecklistsService } from './checklists.service';

/**
 * The office's own checklists. Read by whoever reads visits, since Edit visit
 * lists them; made, changed and deleted by whoever manages visits. A body is
 * validated by the service against the shared schema.
 */
@ApiTags('Administrator application')
@ApiBearerAuth()
@UseGuards(ApiAuthGuard, PermissionsGuard)
@Controller('admin/checklists')
export class ChecklistsController {
  constructor(@Inject(ChecklistsService) private readonly checklists: ChecklistsService) {}

  @Get()
  @RequirePermissions('inspections:read')
  list(@Req() request: AuthenticatedRequest) {
    return this.checklists.list(request.user);
  }

  @Post()
  @RequirePermissions('inspections:manage')
  create(@Req() request: AuthenticatedRequest, @Body() body: unknown) {
    return this.checklists.create(request.user, body);
  }

  @Put(':checklistId')
  @RequirePermissions('inspections:manage')
  update(@Req() request: AuthenticatedRequest, @Param('checklistId', new ParseUUIDPipe()) checklistId: string, @Body() body: unknown) {
    return this.checklists.update(request.user, checklistId, body);
  }

  @Delete(':checklistId')
  @RequirePermissions('inspections:manage')
  remove(@Req() request: AuthenticatedRequest, @Param('checklistId', new ParseUUIDPipe()) checklistId: string) {
    return this.checklists.remove(request.user, checklistId);
  }
}
