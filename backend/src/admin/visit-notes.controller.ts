import { Controller, Get, Header, Inject, Param, ParseUUIDPipe, Req, StreamableFile, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';

import { ApiAuthGuard, PermissionsGuard, RequirePermissions, type AuthenticatedRequest } from '../common/auth';
import { OtherMaterialsService } from '../technician/other-materials.service';
import { VisitNotesService } from '../technician/visit-notes.service';

/**
 * What a technician wrote and photographed on a work order's visit
 * (2026-12-28), for the office to read. Read only: the office writes its own
 * notes on a job elsewhere, and nothing here is changed from the console.
 */
@ApiTags('Administrator application')
@ApiBearerAuth()
@UseGuards(ApiAuthGuard, PermissionsGuard)
@Controller('admin/inspections/:inspectionId')
export class VisitNotesController {
  constructor(
    @Inject(VisitNotesService) private readonly notes: VisitNotesService,
    @Inject(OtherMaterialsService) private readonly otherMaterials: OtherMaterialsService,
  ) {}

  /** What the technician used on the job that was not on the truck (2026-12-29). Read only. */
  @Get('other-materials')
  @RequirePermissions('inspections:read')
  readOtherMaterials(@Req() request: AuthenticatedRequest, @Param('inspectionId', new ParseUUIDPipe()) inspectionId: string) {
    return this.otherMaterials.forOffice(request.user, inspectionId);
  }

  @Get('visit-notes')
  @RequirePermissions('inspections:read')
  read(@Req() request: AuthenticatedRequest, @Param('inspectionId', new ParseUUIDPipe()) inspectionId: string) {
    return this.notes.forOffice(request.user, inspectionId);
  }

  @Get('visit-photos/:photoId/content')
  @Header('Cache-Control', 'private, no-store')
  @RequirePermissions('inspections:read')
  async photoContent(
    @Req() request: AuthenticatedRequest,
    @Param('inspectionId', new ParseUUIDPipe()) inspectionId: string,
    @Param('photoId', new ParseUUIDPipe()) photoId: string,
  ) {
    const file = await this.notes.photoForOffice(request.user, inspectionId, photoId);
    return new StreamableFile(file.bytes, { type: file.mimeType, disposition: `inline; filename="${file.fileName}"` });
  }
}
