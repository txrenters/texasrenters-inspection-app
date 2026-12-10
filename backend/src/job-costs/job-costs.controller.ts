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
import { JOB_RECEIPT_MAX_BYTES } from '@texasrenters/shared';
import { IsDateString, IsInt, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min } from 'class-validator';

import {
  ApiAuthGuard,
  PermissionsGuard,
  RequirePermissions,
  type AuthenticatedRequest,
} from '../common/auth';
import { ApplicationError } from '../common/errors';
import { JobCostsService, type UploadedReceipt } from './job-costs.service';

const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/;

export class JobTimeEntryDto {
  @IsUUID() personId!: string;
  @IsDateString({ strict: true }) date!: string;
  @IsOptional() @IsString() @Matches(CLOCK) startTime?: string | null;
  @IsOptional() @IsString() @Matches(CLOCK) endTime?: string | null;
  @IsInt() @Min(1) @Max(1440) minutes!: number;
  @IsInt() @Min(0) @Max(10_000_000) costPerHourCents!: number;
  @IsOptional() @IsString() @MaxLength(200) jobberVisitId?: string | null;
  @IsOptional() @IsString() @MaxLength(4000) note?: string | null;
}

export class JobExpenseDto {
  @IsDateString({ strict: true }) date!: string;
  @IsString() @MaxLength(200) itemName!: string;
  @IsOptional() @IsString() @MaxLength(4000) description?: string | null;
  @IsInt() @Min(0) @Max(1_000_000_000) totalCents!: number;
  @IsOptional() @IsString() @MaxLength(100) accountingCode?: string | null;
  @IsOptional() @IsUUID() reimburseToId?: string | null;
}

/** Jobber's job ids are base64 and may hold "/" or "+": they travel as a query value, as the job's page has them. */
function jobIdOf(id: string | undefined) {
  if (!id || id.length > 200) throw new ApplicationError(400, 'JOBBER_JOB_ID_REQUIRED', 'Say which job.');
  return id;
}

/**
 * Time and expenses entered on a Jobber job's page in this app (2026-12-10).
 * Kept here only: nothing is sent to Jobber.
 *
 * Read with `inspections:read`, as the job's page; added, changed and removed
 * with `inspections:manage`, as the Timesheet's corrections are.
 */
@ApiTags('Job costs')
@ApiBearerAuth()
@UseGuards(ApiAuthGuard, PermissionsGuard)
@Controller('admin/job-costs')
export class JobCostsController {
  constructor(@Inject(JobCostsService) private readonly costs: JobCostsService) {}

  @Get()
  @RequirePermissions('inspections:read')
  list(@Req() request: AuthenticatedRequest, @Query('jobberJobId') jobberJobId?: string) {
    return this.costs.list(request.user, jobIdOf(jobberJobId));
  }

  @Post('time-entries')
  @RequirePermissions('inspections:manage')
  addTime(@Req() request: AuthenticatedRequest, @Query('jobberJobId') jobberJobId: string | undefined, @Body() body: JobTimeEntryDto) {
    return this.costs.addTime(request.user, jobIdOf(jobberJobId), body);
  }

  @Put('time-entries/:entryId')
  @RequirePermissions('inspections:manage')
  changeTime(@Req() request: AuthenticatedRequest, @Param('entryId', ParseUUIDPipe) entryId: string, @Body() body: JobTimeEntryDto) {
    return this.costs.changeTime(request.user, entryId, body);
  }

  @Delete('time-entries/:entryId')
  @RequirePermissions('inspections:manage')
  removeTime(@Req() request: AuthenticatedRequest, @Param('entryId', ParseUUIDPipe) entryId: string) {
    return this.costs.removeTime(request.user, entryId);
  }

  @Post('expenses')
  @RequirePermissions('inspections:manage')
  addExpense(@Req() request: AuthenticatedRequest, @Query('jobberJobId') jobberJobId: string | undefined, @Body() body: JobExpenseDto) {
    return this.costs.addExpense(request.user, jobIdOf(jobberJobId), body);
  }

  @Put('expenses/:expenseId')
  @RequirePermissions('inspections:manage')
  changeExpense(@Req() request: AuthenticatedRequest, @Param('expenseId', ParseUUIDPipe) expenseId: string, @Body() body: JobExpenseDto) {
    return this.costs.changeExpense(request.user, expenseId, body);
  }

  @Delete('expenses/:expenseId')
  @RequirePermissions('inspections:manage')
  removeExpense(@Req() request: AuthenticatedRequest, @Param('expenseId', ParseUUIDPipe) expenseId: string) {
    return this.costs.removeExpense(request.user, expenseId);
  }

  @Post('expenses/:expenseId/receipt')
  @HttpCode(200)
  @RequirePermissions('inspections:manage')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: JOB_RECEIPT_MAX_BYTES, files: 1 } }))
  attachReceipt(@Req() request: AuthenticatedRequest, @Param('expenseId', ParseUUIDPipe) expenseId: string, @UploadedFile() file?: UploadedReceipt) {
    return this.costs.attachReceipt(request.user, expenseId, file);
  }

  @Get('expenses/:expenseId/receipt/link')
  @RequirePermissions('inspections:read')
  @Header('Cache-Control', 'private, no-store')
  receiptLink(@Req() request: AuthenticatedRequest, @Param('expenseId', ParseUUIDPipe) expenseId: string) {
    return this.costs.receiptLink(request.user, expenseId);
  }

  @Get('expenses/:expenseId/receipt/content')
  @RequirePermissions('inspections:read')
  @Header('Cache-Control', 'private, no-store')
  async receiptContent(@Req() request: AuthenticatedRequest, @Param('expenseId', ParseUUIDPipe) expenseId: string) {
    const receipt = await this.costs.receiptContent(request.user, expenseId);
    return new StreamableFile(receipt.bytes, { type: receipt.contentType, disposition: `inline; filename="${receipt.fileName.replace(/"/g, '')}"` });
  }
}
