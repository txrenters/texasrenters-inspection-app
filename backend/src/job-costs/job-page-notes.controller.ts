/* DTO classes and guards are runtime imports required by Nest metadata. */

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
  Query,
  Req,
  StreamableFile,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { JOB_PAGE_NOTE_MAX, JOB_RECEIPT_MAX_BYTES } from '@texasrenters/shared';
import { IsString, MaxLength, MinLength } from 'class-validator';

import { ApiAuthGuard, PermissionsGuard, RequirePermissions, type AuthenticatedRequest } from '../common/auth';
import { ApplicationError } from '../common/errors';
import type { UploadedReceipt } from './job-costs.service';
import { JobPageNotesService } from './job-page-notes.service';

export class JobPageNoteDto {
  @IsString() @MinLength(1) @MaxLength(JOB_PAGE_NOTE_MAX) text!: string;
}

/** Jobber's job ids are base64 and may hold "/" or "+": they travel as a query value, as the job's page has them. */
function jobIdOf(id: string | undefined) {
  if (!id || id.length > 200) throw new ApplicationError(400, 'JOBBER_JOB_ID_REQUIRED', 'Say which job.');
  return id;
}

/**
 * Notes left on a Jobber job's page in this app (2026-12-28). Kept here only:
 * nothing is sent to Jobber.
 *
 * Read with `inspections:read`, as the job's page; written with
 * `inspections:manage`, as the time and expenses added on the same page are.
 * Changing and deleting a note is its writer's alone, held in the service.
 */
@ApiTags('Job page notes')
@ApiBearerAuth()
@UseGuards(ApiAuthGuard, PermissionsGuard)
@Controller('admin/job-page-notes')
export class JobPageNotesController {
  constructor(@Inject(JobPageNotesService) private readonly notes: JobPageNotesService) {}

  @Get()
  @RequirePermissions('inspections:read')
  list(@Req() request: AuthenticatedRequest, @Query('jobberJobId') jobberJobId?: string) {
    return this.notes.list(request.user, jobIdOf(jobberJobId));
  }

  @Post()
  @RequirePermissions('inspections:manage')
  add(@Req() request: AuthenticatedRequest, @Query('jobberJobId') jobberJobId: string | undefined, @Body() body: JobPageNoteDto) {
    return this.notes.add(request.user, jobIdOf(jobberJobId), body);
  }

  @Put(':noteId')
  @RequirePermissions('inspections:manage')
  change(@Req() request: AuthenticatedRequest, @Param('noteId', ParseUUIDPipe) noteId: string, @Body() body: JobPageNoteDto) {
    return this.notes.change(request.user, noteId, body);
  }

  @Delete(':noteId')
  @RequirePermissions('inspections:manage')
  remove(@Req() request: AuthenticatedRequest, @Param('noteId', ParseUUIDPipe) noteId: string) {
    return this.notes.remove(request.user, noteId);
  }

  @Post(':noteId/files')
  @HttpCode(200)
  @RequirePermissions('inspections:manage')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: JOB_RECEIPT_MAX_BYTES, files: 1 } }))
  attach(@Req() request: AuthenticatedRequest, @Param('noteId', ParseUUIDPipe) noteId: string, @UploadedFile() file?: UploadedReceipt) {
    return this.notes.attach(request.user, noteId, file);
  }

  @Get('files/:fileId/link')
  @RequirePermissions('inspections:read')
  @Header('Cache-Control', 'private, no-store')
  fileLink(@Req() request: AuthenticatedRequest, @Param('fileId', ParseUUIDPipe) fileId: string) {
    return this.notes.fileLink(request.user, fileId);
  }

  @Get('files/:fileId/content')
  @RequirePermissions('inspections:read')
  @Header('Cache-Control', 'private, no-store')
  async fileContent(@Req() request: AuthenticatedRequest, @Param('fileId', ParseUUIDPipe) fileId: string) {
    const file = await this.notes.fileContent(request.user, fileId);
    return new StreamableFile(file.bytes, { type: file.contentType, disposition: `inline; filename="${file.fileName.replace(/"/g, '')}"` });
  }
}
