import { tmpdir } from 'node:os';

import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  Inject,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Req,
  StreamableFile,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { UserRole, VISIT_PHOTO_MAX_BYTES } from '@texasrenters/shared';
import { diskStorage } from 'multer';

import { ApiAuthGuard, Roles, RolesGuard, type AuthenticatedRequest } from '../common/auth';
import { OfficeJobNotesService } from './office-job-notes.service';
import { OtherMaterialsService } from './other-materials.service';
import { VisitNotesService, type UploadedVisitPhoto } from './visit-notes.service';

/**
 * A work order's visit while it runs, on the phone (2026-12-28): its notes,
 * their photographs, and the checklists the office put on it. For signed-in
 * technicians only. There is no technician in these paths or bodies: the
 * server reads who is asking from the session, and a visit that is not theirs
 * is not there.
 */
@ApiTags('Technician mobile application')
@ApiBearerAuth()
@UseGuards(ApiAuthGuard, RolesGuard)
@Roles(UserRole.INSPECTION_TECHNICIAN)
@Controller('technician/inspections/:inspectionId')
export class TechnicianVisitNotesController {
  constructor(
    @Inject(VisitNotesService) private readonly notes: VisitNotesService,
    @Inject(OfficeJobNotesService) private readonly officeNotes: OfficeJobNotesService,
    @Inject(OtherMaterialsService) private readonly otherMaterials: OtherMaterialsService,
  ) {}

  /** What was used on the job that was not on the truck (2026-12-29), for any kind of visit they are on. */
  @Get('other-materials')
  otherMaterialsMine(@Req() request: AuthenticatedRequest, @Param('inspectionId', ParseUUIDPipe) inspectionId: string) {
    return this.otherMaterials.mine(request.user, inspectionId);
  }

  /** The id is the phone's own, so the same item sent twice is one item. */
  @Put('other-materials/:materialId')
  addOtherMaterial(
    @Req() request: AuthenticatedRequest,
    @Param('inspectionId', ParseUUIDPipe) inspectionId: string,
    @Param('materialId', ParseUUIDPipe) materialId: string,
    @Body() body: unknown,
  ) {
    return this.otherMaterials.add(request.user, inspectionId, materialId, body);
  }

  @Delete('other-materials/:materialId')
  removeOtherMaterial(
    @Req() request: AuthenticatedRequest,
    @Param('inspectionId', ParseUUIDPipe) inspectionId: string,
    @Param('materialId', ParseUUIDPipe) materialId: string,
  ) {
    return this.otherMaterials.remove(request.user, inspectionId, materialId);
  }

  /** The office's notes on the visit's job (2026-12-29): every one, read-only, for any kind of visit they are on. */
  @Get('job-notes')
  jobNotes(@Req() request: AuthenticatedRequest, @Param('inspectionId', ParseUUIDPipe) inspectionId: string) {
    return this.officeNotes.mine(request.user, inspectionId);
  }

  @Get('visit-notes')
  mine(@Req() request: AuthenticatedRequest, @Param('inspectionId', ParseUUIDPipe) inspectionId: string) {
    return this.notes.mine(request.user, inspectionId);
  }

  /** The id is the phone's own, so the same note sent twice is one note. */
  @Put('visit-notes/:noteId')
  addNote(
    @Req() request: AuthenticatedRequest,
    @Param('inspectionId', ParseUUIDPipe) inspectionId: string,
    @Param('noteId', ParseUUIDPipe) noteId: string,
    @Body() body: unknown,
  ) {
    return this.notes.addNote(request.user, inspectionId, noteId, body);
  }

  @Post('visit-notes/:noteId/photos')
  @HttpCode(200)
  @UseInterceptors(
    FileInterceptor('file', {
      storage: diskStorage({ destination: tmpdir() }),
      limits: { fileSize: VISIT_PHOTO_MAX_BYTES, files: 1 },
    }),
  )
  addPhoto(
    @Req() request: AuthenticatedRequest,
    @Param('inspectionId', ParseUUIDPipe) inspectionId: string,
    @Param('noteId', ParseUUIDPipe) noteId: string,
    @Body() body: Record<string, unknown>,
    @UploadedFile() file?: UploadedVisitPhoto,
  ) {
    return this.notes.addPhoto(request.user, inspectionId, noteId, body, file);
  }

  @Get('visit-photos/:photoId/content')
  @Header('Cache-Control', 'private, no-store')
  async photoContent(
    @Req() request: AuthenticatedRequest,
    @Param('inspectionId', ParseUUIDPipe) inspectionId: string,
    @Param('photoId', ParseUUIDPipe) photoId: string,
  ) {
    const file = await this.notes.photoMine(request.user, inspectionId, photoId);
    return new StreamableFile(file.bytes, { type: file.mimeType, disposition: `inline; filename="${file.fileName}"` });
  }

  @Get('visit-checklists')
  checklists(@Req() request: AuthenticatedRequest, @Param('inspectionId', ParseUUIDPipe) inspectionId: string) {
    return this.notes.checklists(request.user, inspectionId);
  }

  @Put('visit-checklists/:checklistId')
  saveChecklist(
    @Req() request: AuthenticatedRequest,
    @Param('inspectionId', ParseUUIDPipe) inspectionId: string,
    @Param('checklistId', ParseUUIDPipe) checklistId: string,
    @Body() body: unknown,
  ) {
    return this.notes.saveChecklist(request.user, inspectionId, checklistId, body);
  }
}
