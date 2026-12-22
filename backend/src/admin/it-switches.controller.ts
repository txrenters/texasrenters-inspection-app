import { Body, Controller, Get, Inject, Param, Put, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { IsBoolean } from 'class-validator';

import { ApiAuthGuard, PermissionsGuard, RequirePermissions, type AuthenticatedRequest } from '../common/auth';
import { ItSwitchesService } from './it-switches.service';

export class ItSwitchDto {
  @IsBoolean() on!: boolean;
}

/**
 * IT tools > Switches. Read by anyone who reads the Schedule, since a switch
 * decides what its windows offer; turned only with `system:manage`, like the
 * rest of IT tools.
 */
@ApiTags('IT tools')
@ApiBearerAuth()
@UseGuards(ApiAuthGuard, PermissionsGuard)
@Controller('admin/it-switches')
export class ItSwitchesController {
  constructor(@Inject(ItSwitchesService) private readonly switches: ItSwitchesService) {}

  @Get()
  @RequirePermissions('inspections:read')
  read(@Req() request: AuthenticatedRequest) {
    return this.switches.read(request.user);
  }

  @Put(':key')
  @RequirePermissions('system:manage')
  set(@Req() request: AuthenticatedRequest, @Param('key') key: string, @Body() body: ItSwitchDto) {
    return this.switches.set(request.user, key, body.on);
  }
}
