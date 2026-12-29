/* DTO classes and guards are runtime imports required by Nest metadata. */
import { Body, Controller, Get, HttpCode, Inject, Param, ParseUUIDPipe, Post, Query, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import {
  CAMERA_COMMANDS,
  CAMERA_PLAYBACK_STATES,
  type CameraCommand,
  type CameraCommandInput,
  type CameraKeepInput,
  type CameraMatchInput,
  type CameraPlaybackInput,
  type CameraPlaybackState,
} from '@texasrenters/shared';
import { Type } from 'class-transformer';
import { IsBoolean, IsDefined, IsIn, IsInt, IsISO8601, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, MinLength, ValidateNested } from 'class-validator';

import { ApiAuthGuard, PermissionsGuard, RequirePermissions, type AuthenticatedRequest } from '../../common/auth';
import { CameraLiveService } from './camera-live.service';
import { CameraRecordingsService } from './camera-recordings.service';
import { CamerasService } from './cameras.service';

/** A calendar day in Texas, as the console sends it: `2026-12-29`. */
const DAY = /^\d{4}-\d{2}-\d{2}$/;

export class CamerasDayDto {
  @Matches(DAY) @IsISO8601({ strict: true }) date!: string;
}

export class CameraHoursDto extends CamerasDayDto {
  /** `week` is the Sunday to Saturday the day is in. */
  @IsOptional() @IsIn(['day', 'week']) span?: 'day' | 'week';
}

export class CameraMatchDto implements CameraMatchInput {
  @Matches(/^(person:.+|camera:[0-9a-f-]{36})$/i) @MaxLength(210) holderKey!: string;
  @IsUUID() technicianId!: string;
}

export class CameraCommandDto implements CameraCommandInput {
  @IsIn(CAMERA_COMMANDS) command!: CameraCommand;
}

export class CameraPlaybackDto implements CameraPlaybackInput {
  @IsInt() @Min(1) @Max(1_000_000) sequence!: number;
  @IsInt() @Min(0) @Max(86_400_000) playedMilliseconds!: number;
  @IsIn(CAMERA_PLAYBACK_STATES) state!: CameraPlaybackState;
}

export class CameraKeepDto implements CameraKeepInput {
  @IsDefined() @ValidateNested() @Type(() => CameraPlaybackDto) playback!: CameraPlaybackDto;
  @IsOptional() @IsBoolean() stillWatching?: boolean;
}

export class CameraStopDto {
  @IsOptional() @ValidateNested() @Type(() => CameraPlaybackDto) playback?: CameraPlaybackDto;
}

export class CameraPlayDto {
  @IsString() @MinLength(1) @MaxLength(300) recordingId!: string;
}

/**
 * The office's Plix body cameras (2026-12-30).
 *
 * Three permissions, because they are three decisions: seeing who is on shift
 * and for how long, watching and hearing somebody at work, and starting or
 * ending their shift. Saying which technician a Plix name is puts hours beside
 * a timesheet, so it takes the timesheet's own permission as well.
 */
@ApiTags('Cameras')
@ApiBearerAuth()
@UseGuards(ApiAuthGuard, PermissionsGuard)
@Controller('admin/cameras')
export class CamerasController {
  constructor(
    @Inject(CamerasService) private readonly cameras: CamerasService,
    @Inject(CameraLiveService) private readonly live: CameraLiveService,
    @Inject(CameraRecordingsService) private readonly recordings: CameraRecordingsService,
  ) {}

  @Get('day')
  @RequirePermissions('cameras:read')
  day(@Req() request: AuthenticatedRequest, @Query() query: CamerasDayDto) {
    return this.cameras.day(request.user, query.date);
  }

  @Get('hours')
  @RequirePermissions('cameras:read')
  hours(@Req() request: AuthenticatedRequest, @Query() query: CameraHoursDto) {
    return this.cameras.hours(request.user, query.date, query.span ?? 'day');
  }

  @Get('recordings')
  @RequirePermissions('cameras:read')
  listRecordings(@Req() request: AuthenticatedRequest, @Query() query: CamerasDayDto) {
    return this.recordings.day(request.user, query.date);
  }

  /** A post, not a read: every one is written to the audit log, and Plix makes a link for it. */
  @Post('recordings/play')
  @RequirePermissions('cameras:read', 'cameras:watch')
  @HttpCode(200)
  play(@Req() request: AuthenticatedRequest, @Body() body: CameraPlayDto) {
    return this.recordings.play(request.user, body.recordingId);
  }

  @Get('matching')
  @RequirePermissions('cameras:read', 'inspections:manage')
  matching(@Req() request: AuthenticatedRequest) {
    return this.cameras.matching(request.user);
  }

  @Post('matching')
  @RequirePermissions('cameras:read', 'inspections:manage')
  @HttpCode(200)
  match(@Req() request: AuthenticatedRequest, @Body() body: CameraMatchDto) {
    return this.cameras.match(request.user, body);
  }

  @Post('live/:viewId/keep')
  @RequirePermissions('cameras:read', 'cameras:watch')
  @HttpCode(200)
  keep(@Req() request: AuthenticatedRequest, @Param('viewId', ParseUUIDPipe) viewId: string, @Body() body: CameraKeepDto) {
    return this.live.keep(request.user, viewId, body);
  }

  @Post('live/:viewId/stop')
  @RequirePermissions('cameras:read', 'cameras:watch')
  @HttpCode(200)
  stop(@Req() request: AuthenticatedRequest, @Param('viewId', ParseUUIDPipe) viewId: string, @Body() body: CameraStopDto) {
    return this.live.stop(request.user, viewId, body.playback);
  }

  @Post(':cameraId/live')
  @RequirePermissions('cameras:read', 'cameras:watch')
  @HttpCode(200)
  watch(@Req() request: AuthenticatedRequest, @Param('cameraId', ParseUUIDPipe) cameraId: string) {
    return this.live.start(request.user, cameraId);
  }

  @Post(':cameraId/command')
  @RequirePermissions('cameras:read', 'cameras:control')
  @HttpCode(200)
  command(@Req() request: AuthenticatedRequest, @Param('cameraId', ParseUUIDPipe) cameraId: string, @Body() body: CameraCommandDto) {
    return this.cameras.command(request.user, cameraId, body.command);
  }
}
