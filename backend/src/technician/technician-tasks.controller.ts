import { tmpdir } from 'node:os';

import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Inject,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  StreamableFile,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { TASK_PHOTO_MAX_BYTES, UserRole } from '@texasrenters/shared';
import { diskStorage } from 'multer';

import { ApiAuthGuard, Roles, RolesGuard, type AuthenticatedRequest } from '../common/auth';
import { TechnicianTasksService, type UploadedTaskPhoto } from './technician-tasks.service';

/**
 * The Schedule's tasks on the phone (2026-12-08). For signed-in technicians
 * only, as every phone route is. There is no technician in these paths or
 * bodies: the server reads who is asking from the session, and a task that is
 * not theirs is not there.
 */
@ApiTags('Technician mobile application')
@ApiBearerAuth()
@UseGuards(ApiAuthGuard, RolesGuard)
@Roles(UserRole.INSPECTION_TECHNICIAN)
@Controller('technician')
export class TechnicianTasksController {
  constructor(@Inject(TechnicianTasksService) private readonly tasks: TechnicianTasksService) {}

  @Get('tasks')
  mine(@Req() request: AuthenticatedRequest, @Query('date') date?: string) {
    return this.tasks.mine(request.user, date);
  }

  @Get('tasks/:id')
  one(@Req() request: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string) {
    return this.tasks.one(request.user, id);
  }

  @Post('tasks/:id/start')
  @HttpCode(200)
  start(@Req() request: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() body: Record<string, unknown>) {
    return this.tasks.start(request.user, id, body);
  }

  @Post('tasks/:id/photos')
  @HttpCode(200)
  @UseInterceptors(
    FileInterceptor('file', {
      storage: diskStorage({ destination: tmpdir() }),
      limits: { fileSize: TASK_PHOTO_MAX_BYTES, files: 1 },
    }),
  )
  addPhoto(
    @Req() request: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: Record<string, unknown>,
    @UploadedFile() file?: UploadedTaskPhoto,
  ) {
    return this.tasks.addPhoto(request.user, id, body, file);
  }

  @Get('tasks/:id/photos/:photoId/content')
  @Header('Cache-Control', 'private, no-store')
  async photoContent(
    @Req() request: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('photoId', ParseUUIDPipe) photoId: string,
  ) {
    const file = await this.tasks.photoContent(request.user, id, photoId);
    return new StreamableFile(file.bytes, { type: file.mimeType, disposition: `inline; filename="${file.fileName}"` });
  }

  @Post('tasks/:id/complete')
  @HttpCode(200)
  complete(@Req() request: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() body: Record<string, unknown>) {
    return this.tasks.complete(request.user, id, body);
  }
}
