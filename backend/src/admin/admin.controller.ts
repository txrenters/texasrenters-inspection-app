/* DTO classes and guards are runtime imports required by Nest metadata. */
/* eslint-disable @typescript-eslint/consistent-type-imports */
import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  Inject,
  Param,
  Optional,
  Patch,
  ParseEnumPipe,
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
import { AiProvider, InspectionType, ReportShareKind } from '@prisma/client';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';

import {
  ApiAuthGuard,
  PermissionsGuard,
  RequireAnyPermission,
  RequirePermissions,
  type AuthenticatedRequest,
} from '../common/auth';
import { businessDayFromQuery } from '../common/business-day';
import { ApplicationError } from '../common/errors';
import { CacheInvalidateDto, CacheNamespaceDto } from '../cache/cache-admin.dto';
import { PasswordResetService } from '../auth/password-reset.service';
import { InspectionImportService } from './inspection-import/inspection-import.service';
import type { UploadedReport } from './inspection-import/inspection-import.service';
import { AccessService } from './access.service';
import { AccountProfileService } from './account-profile.service';
import { JobberAddressSearchService } from '../integrations/jobber/jobber-address-search.service';
import { JobberDayService } from '../integrations/jobber/jobber-day.service';
import { withJobberWork } from '../integrations/jobber/jobber-map-work';
import { RouteService } from '../routing/route.service';
import { TechnicianTimelineService } from '../technician/technician-timeline.service';
import { PropertyGeocodingService } from './property-geocoding.service';
import { StreetDataService } from '../street-data/street-data.service';

/** What a new address placed by this app's own street list says placed it. */
const STREET_LIST_SOURCE = 'STREET_LIST';
import { TechnicianLocationService } from '../technician/technician-location.service';
import { ChecklistPrefillService } from '../technician/checklist-prefill.service';
import { RecordingSummaryService } from '../technician/recording-summary.service';
import { CacheInvalidationService } from '../cache/cache-invalidation.service';
import { CacheService } from '../cache/cache.service';
import { MailService } from '../mail/mail.service';
import {
  AdminFindingsQueryDto,
  AiScorecardQueryDto,
  ApprovePropertyAreasDto,
  AssignmentDto,
  AssignmentListQueryDto,
  AuditListQueryDto,
  DoneTechnicianDto,
  ChargeReviewDto,
  ChargeRuleDto,
  CommitInspectionImportDto,
  CreateAdminInspectionDto,
  AddJobWorkDto,
  CreateAdminJobDto,
  JobberBookingContextQueryDto,
  UpdateJobberVisitDto,
  AdminChecklistAssessmentDto,
  CreateAreaChecklistItemDto,
  CreateChargeDto,
  CreateEvidenceRequestDto,
  CreateFindingDto,
  CreatePropertyAreaDto,
  CreateReportShareDto,
  CreateTechnicianDto,
  DeleteInspectionsDto,
  DeletePropertyAreasDto,
  CompleteInspectionDto,
  FinalizeInspectionDto,
  FindingEditDto,
  FindingRejectDto,
  FindingReviewDto,
  InspectionFollowUpDto,
  OfficePhotoUploadDto,
  InspectionReportDetailsDto,
  RemovePhotoDto,
  ReplacePhotoDto,
  InspectionListQueryDto,
  InspectionTbdDto,
  InspectionUnderReviewDto,
  LeaseListQueryDto,
  AddInspectionAreasDto,
  MergeInspectionAreasDto,
  PetCandidateReviewDto,
  PortfolioListQueryDto,
  PropertyListQueryDto,
  TenantListQueryDto,
  RejectPropertyAreaDto,
  ReopenInspectionDto,
  GrantTechnicianSkillDto,
  RevokeTechnicianSkillDto,
  SaveAiGuidanceDto,
  StartAiEvaluationDto,
  SetSkillRequirementDto,
  SkillCatalogQueryDto,
  TechnicianListQueryDto,
  TechnicianSkillDto,
  UpdateTechnicianSkillDto,
  TechnicianStatusDto,
  TestMailDto,
  UnassignDto,
  UnitListQueryDto,
  UpdateAdminInspectionDto,
  UpdateAiProviderDto,
  UpdateAiRoutingDto,
  UpdateAiVisualReviewDto,
  LocatePropertyFromStopDto,
  SetPropertyGeofenceDto,
  UpdateAreaChecklistItemDto,
  UpdateAreaMarkerDto,
  UpdatePropertyAreaDto,
  UploadFloorPlanDto,
  RecordingActionRepairDto,
} from './admin.dto';
import { UpdateProfileDto } from './access.dto';
import { AdminService, type UploadedOfficePhoto } from './admin.service';
import { AiEvaluationService } from './ai-evaluation.service';
import { AiGuidanceService } from './ai-guidance.service';
import { AiProviderSettingsService } from './ai-provider-settings.service';
import { ChargeService } from './charge.service';
import { ComparisonReportService } from './comparison-report.service';
import { ComparisonService } from './comparison.service';
import { FloorPlanAdminService, type UploadedFloorPlan } from './floor-plan-admin.service';
import { AreaEvidenceService } from './area-evidence.service';
import { ProfileDeletionService } from './profile-deletion.service';
import { ReportShareService } from './report-share.service';
import { TechnicianProvisioningService } from './technician-provisioning.service';
import { TechnicianSkillsService } from './technician-skills.service';

/**
 * The map's two feeds are tagged separately from the rest of this controller.
 *
 * The API reference groups by tag, and a reader looking for "where do the map
 * pins come from" should not have to know they are served by AdminController
 * alongside ninety-six other routes. The tag is per-handler rather than a new
 * controller because that is all this needs: the routes belong here, only their
 * *documentation* wants its own heading.
 */
export const CONSOLE_MAP_TAG = 'Console map';

/**
 * The other groupings worth pulling out of this controller.
 *
 * `Administrator application` is where every console route lands by default,
 * and at ninety-odd entries it stops being a category and becomes a haystack.
 * These three are coherent bodies of work a reader arrives looking for, so they
 * get headings of their own — again per-handler, because the routes belong here
 * and only their documentation wants separating.
 */
export const FLOOR_PLAN_TAG = 'Floor plans';
export const AREA_EVIDENCE_TAG = 'Area evidence';
export const CHARGES_TAG = 'Charges';
export const INSPECTION_IMPORT_TAG = 'Inspection imports';

@ApiTags('Administrator application')
@ApiBearerAuth()
@UseGuards(ApiAuthGuard, PermissionsGuard)
@Controller('admin')
export class AdminController {
  constructor(
    private readonly service: AdminService,
    private readonly aiSettings: AiProviderSettingsService,
    private readonly technicianProvisioning: TechnicianProvisioningService,
    private readonly floorPlans: FloorPlanAdminService,
    private readonly reportShares: ReportShareService,
    private readonly comparison: ComparisonService,
    private readonly comparisonReport: ComparisonReportService,
    private readonly locations: TechnicianLocationService,
    private readonly propertyGeocoding: PropertyGeocodingService,
    private readonly streets: StreetDataService,
    private readonly passwordResets: PasswordResetService,
    private readonly inspectionImports: InspectionImportService,
    private readonly routes: RouteService,
    private readonly jobberDays: JobberDayService,
    private readonly timelines: TechnicianTimelineService,
    private readonly areaEvidence: AreaEvidenceService,
    private readonly charges: ChargeService,
    private readonly mailer: MailService,
    private readonly profileDeletion: ProfileDeletionService,
    private readonly access: AccessService,
    private readonly skills: TechnicianSkillsService,
    private readonly guidance: AiGuidanceService,
    private readonly evaluations: AiEvaluationService,
    private readonly profiles: AccountProfileService,
    @Optional() @Inject(CacheService) private readonly cache?: CacheService,
    @Optional()
    @Inject(CacheInvalidationService)
    private readonly cacheInvalidation?: CacheInvalidationService,
    // Last and optional only so suites building this with `new` keep their
    // shape; `module-graph.spec` proves Nest hands it over.
    @Optional()
    @Inject(ChecklistPrefillService)
    private readonly checklistPrefill?: ChecklistPrefillService,
    @Optional()
    @Inject(RecordingSummaryService)
    private readonly recordingSummary?: RecordingSummaryService,
    @Optional()
    @Inject(JobberAddressSearchService)
    private readonly jobberAddressSearch?: JobberAddressSearchService,
  ) {}

  private summaries() {
    if (!this.recordingSummary)
      throw new ApplicationError(
        503,
        'RECORDING_SUMMARY_UNAVAILABLE',
        'Summarizing the recordings is not available.',
      );
    return this.recordingSummary;
  }

  private prefill() {
    if (!this.checklistPrefill)
      throw new ApplicationError(
        503,
        'CHECKLIST_PREFILL_UNAVAILABLE',
        'Filling the checklist from the narration is not available.',
      );
    return this.checklistPrefill;
  }

  @Get('profile') profile(@Req() request: AuthenticatedRequest) {
    return this.service.profile(request.user);
  }
  @Get('dashboard')
  @RequirePermissions('dashboard:read')
  dashboard(@Req() request: AuthenticatedRequest) {
    return this.service.dashboard(request.user);
  }

  /** The schedule ahead and each quarter's plan, for the dashboard's charts. */
  @Get('dashboard/outlook')
  @RequirePermissions('dashboard:read')
  dashboardOutlook(@Req() request: AuthenticatedRequest) {
    return this.service.dashboardOutlook(request.user);
  }

  @Get('portfolios')
  @RequirePermissions('properties:read')
  portfolios(@Req() request: AuthenticatedRequest, @Query() query: PortfolioListQueryDto) {
    return this.service.portfolios(request.user, query);
  }
  /** Tenancies from the office report, including benefit-package enrolment. */
  @Get('tenants')
  @RequirePermissions('properties:read')
  tenants(@Req() request: AuthenticatedRequest, @Query() query: TenantListQueryDto) {
    return this.service.tenants(request.user, query);
  }

  @Get('properties')
  @RequirePermissions('properties:read')
  properties(@Req() request: AuthenticatedRequest, @Query() query: PropertyListQueryDto) {
    return this.service.properties(request.user, query);
  }
  /**
   * Creates one demo property, for demonstrating the app.
   *
   * `properties:manage` rather than `properties:read`, because it writes into
   * the table every other surface reads from — see `demo-property.ts` for what
   * keeps it out of the Propertyware sync's way. No body: the fixture is fixed,
   * so there is nothing for a caller to get wrong.
   *
   * Declared before `properties/:propertyId` for readability only; the two are
   * different methods and Nest never confuses them.
   */
  /** "Select or create a client": the clients made in this app, searched by name, phone, email or address. */
  @Get('clients')
  @RequirePermissions('properties:read')
  clients(@Req() request: AuthenticatedRequest, @Query('search') search?: string) {
    return this.service.clients(request.user, typeof search === 'string' ? search : undefined);
  }
  /**
   * "New client": a client and the address work is done at, kept in this app
   * (2026-12-17). `inspections:manage`, the permission that makes the job the
   * address is being added for. One address lookup, so its pin is on the map.
   */
  @Post('clients')
  @RequirePermissions('inspections:manage')
  createClient(@Req() request: AuthenticatedRequest, @Body() body: Record<string, unknown>) {
    return this.service.createClientAddress(request.user, null, body, (address) => this.placeNewAddress(address));
  }
  /**
   * An address saved in Jobber, chosen in the Schedule's search: made a place
   * here from this app's stored copy. Jobber is asked and told nothing.
   * Declared before `clients/:clientId/properties` for readability only.
   */
  @Post('clients/from-jobber')
  @RequirePermissions('inspections:manage')
  createFromJobberAddress(@Req() request: AuthenticatedRequest, @Body() body: Record<string, unknown>) {
    return this.service.createClientAddress(request.user, { jobber: true }, body, (address) => this.placeNewAddress(address));
  }
  /**
   * Addresses saved in Jobber that are not a place here yet. This database's
   * copy; and Jobber's own search, bounded, when the copy has none for what
   * reads as an address -- one made in Jobber since the copy's daily walk.
   */
  @Get('jobber-addresses')
  @RequirePermissions('properties:read')
  jobberAddresses(@Req() request: AuthenticatedRequest, @Query('search') search?: string) {
    const typed = typeof search === 'string' ? search : undefined;
    return this.jobberAddressSearch ? this.jobberAddressSearch.search(request.user, typed) : this.service.jobberAddresses(request.user, typed);
  }
  /**
   * "Find": an address typed on one line, read into street, city, state and
   * ZIP by the free Census geocoder. Once a press, capped a day, writes nothing.
   */
  @Get('addresses/find')
  @RequirePermissions('inspections:manage')
  async findAddress(@Query('address') address?: string) {
    const found = await this.propertyGeocoding.findAddress(typeof address === 'string' ? address : '');
    if (found === undefined)
      throw new ApplicationError(503, 'ADDRESS_FIND_UNAVAILABLE', 'The address service could not be asked just now. Type the address in the fields below.');
    return { found };
  }
  /**
   * The list under the Address box while it is typed: places OpenStreetMap
   * holds, free, remembered for ten minutes and capped a day. Empty when it
   * cannot be asked -- the form is typed as before. Writes nothing.
   */
  @Get('addresses/suggest')
  @RequirePermissions('inspections:manage')
  async suggestAddresses(@Query('address') address?: string) {
    const typed = typeof address === 'string' ? address : '';
    // Our own streets first (2026-12-29): a house number on a street this app holds is answered from its
    // database, and no service is asked. Anything else -- a store's name, a street it does not hold -- is
    // asked as before; where the street is ours and the number is on none of it, the list says so.
    const ours = await this.streets.suggest(typed);
    if (ours.suggestions.length) return { suggestions: ours.suggestions, hint: null };
    const suggestions = await this.propertyGeocoding.suggestAddresses(typed);
    return { suggestions, hint: suggestions.length ? null : ours.hint };
  }

  /**
   * Where a new address is: the geocoder's answer, as before; and where it has none, the address's place
   * along its street by this app's own street list (2026-12-29), so a new address is on the map without
   * waiting on anybody. Only for an address being added: no existing property is placed again by this.
   */
  private async placeNewAddress(address: string) {
    const answer = await this.propertyGeocoding.geocodeAddress(address);
    if (answer) return answer;
    const place = await this.streets.placeOfLine(address);
    return place ? { ...place, precision: 'INTERPOLATED' as const, matchedAddress: null, source: STREET_LIST_SOURCE } : null;
  }
  /** "+ Add client": a client for an address made here that has none yet. */
  @Post('properties/:propertyId/client')
  @RequirePermissions('inspections:manage')
  addClientToAddress(
    @Req() request: AuthenticatedRequest,
    @Param('propertyId', ParseUUIDPipe) id: string,
    @Body() body: Record<string, unknown>,
  ) {
    return this.service.addClientToAddress(request.user, id, body);
  }
  /** What a store's, an office's or another address made here is called, and which of them it is. Nothing is looked up. */
  @Patch('properties/:propertyId/place')
  @RequirePermissions('inspections:manage')
  editPlace(@Req() request: AuthenticatedRequest, @Param('propertyId', ParseUUIDPipe) id: string, @Body() body: Record<string, unknown>) {
    return this.service.editPlace(request.user, id, body);
  }
  /** Another address for a client already here. */
  @Post('clients/:clientId/properties')
  @RequirePermissions('inspections:manage')
  addClientAddress(@Req() request: AuthenticatedRequest, @Param('clientId', ParseUUIDPipe) clientId: string, @Body() body: Record<string, unknown>) {
    return this.service.createClientAddress(request.user, { clientId }, body, (address) => this.placeNewAddress(address));
  }
  /** The client an address made in this app is one of; null for a home from Propertyware. */
  @Get('properties/:propertyId/client')
  @RequirePermissions('properties:read')
  propertyClient(@Req() request: AuthenticatedRequest, @Param('propertyId', ParseUUIDPipe) id: string) {
    return this.service.propertyClient(request.user, id);
  }
  @Post('properties/demo')
  @RequirePermissions('properties:manage')
  createDemoProperty(@Req() request: AuthenticatedRequest) {
    return this.service.createDemoProperty(request.user);
  }
  /**
   * Deletes one demo property, permanently.
   *
   * `properties:manage` is the gate on the property. It is **not** the gate on
   * its inspections: a demo property that has been demonstrated at holds
   * recordings in Cloudflare Stream, and the service refuses unless the caller
   * also holds `inspections:delete` — the key that exists to gate exactly that.
   * Declaring both here instead would make a clean demo property undeletable by
   * the person who created it, which is the ordinary case.
   *
   * `demo` is the last segment rather than a bare `DELETE properties/:id`, so
   * there is no route on this controller that could ever be pointed at a real
   * property by changing one path parameter.
   */
  @Delete('properties/:propertyId/demo')
  @RequirePermissions('properties:manage')
  deleteDemoProperty(@Req() request: AuthenticatedRequest, @Param('propertyId') id: string) {
    return this.service.deleteDemoProperty(request.user, id);
  }
  @Get('properties/:propertyId')
  @RequirePermissions('properties:read')
  property(@Req() request: AuthenticatedRequest, @Param('propertyId') id: string) {
    return this.service.property(request.user, id);
  }
  /**
   * The access codes and owner phones, behind `properties:manage` rather than
   * the page's `properties:read`: they open a tenant's home and reach its owner.
   */
  @Get('properties/:propertyId/private-details')
  @RequirePermissions('properties:manage')
  propertyPrivateDetails(@Req() request: AuthenticatedRequest, @Param('propertyId') id: string) {
    return this.service.propertyPrivateDetails(request.user, id);
  }
  /**
   * The street and zone the Schedule's New Job window writes an inspection's
   * title from (2026-12-29). Behind the window's own permission; this app's
   * tables only, no provider.
   */
  @Get('properties/:propertyId/job-title-parts')
  @RequirePermissions('inspections:manage')
  propertyJobTitleParts(@Req() request: AuthenticatedRequest, @Param('propertyId', ParseUUIDPipe) id: string) {
    return this.service.propertyJobTitleParts(request.user, id);
  }
  @Get('properties/:propertyId/lease-summary')
  @RequirePermissions('properties:read')
  leaseSummary(@Req() request: AuthenticatedRequest, @Param('propertyId') id: string) {
    return this.service.propertyLeaseSummary(request.user, id);
  }
  @Get('properties/:propertyId/area-summary')
  @RequirePermissions('properties:read')
  areaSummary(@Req() request: AuthenticatedRequest, @Param('propertyId') id: string) {
    return this.service.propertyAreaSummary(request.user, id);
  }
  @Get('properties/:propertyId/units')
  @RequirePermissions('properties:read')
  units(
    @Req() request: AuthenticatedRequest,
    @Param('propertyId') id: string,
    @Query() query: UnitListQueryDto,
  ) {
    return this.service.units(request.user, id, query);
  }

  @Get('properties/:propertyId/floor-plans')
  @ApiTags(FLOOR_PLAN_TAG)
  @RequirePermissions('properties:read')
  floorPlanList(@Req() request: AuthenticatedRequest, @Param('propertyId') id: string) {
    return this.floorPlans.list(request.user, id);
  }
  @Post('properties/:propertyId/floor-plans')
  @ApiTags(FLOOR_PLAN_TAG)
  @RequirePermissions('properties:manage')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 20_000_000, files: 1 } }))
  uploadFloorPlan(
    @Req() request: AuthenticatedRequest,
    @Param('propertyId') id: string,
    @Body() body: UploadFloorPlanDto,
    @UploadedFile() file?: UploadedFloorPlan,
  ) {
    return this.floorPlans.upload(request.user, id, file, body.unitId);
  }
  /**
   * Read an inspection done outside this app, from the PDF it produced.
   *
   * Two steps, because the parser will not guess: the read reports what a
   * person should look at -- a label the templates do not carry, a row the
   * inspector typed by hand, a photograph whose caption did not resolve -- and
   * a separate call writes it.
   *
   * Imported *into* an inspection that already exists. Jobber creates the
   * move-in when the visit completes, so the record is here with nothing in
   * it — the walk happened, the evidence went to another system. This puts the
   * evidence back, which is why there is no route that creates one.
   *
   * Behind `inspections:manage`, the key for editing an inspection, because
   * that is exactly what this does.
   *
   * The size limit is well above the floor-plan route's. These reports carry a
   * photograph of every wall -- the one this was built against is 73 MB across
   * 376 of them -- and refusing at 20 MB would refuse nearly all of them.
   */
  /**
   * Start reading one, and answer before it has been read.
   *
   * The response is a job id. A 48-page report with 376 photographs takes
   * longer than a browser will wait, and holding the request open is how
   * floor-plan extraction used to fail -- the handler finished and logged
   * success while the caller saw an empty response. Closing the tab now costs
   * nothing; the reading continues and the job is still there afterwards.
   */
  @Post('inspections/:inspectionId/inspection-imports')
  @ApiTags(INSPECTION_IMPORT_TAG)
  @RequirePermissions('inspections:manage')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 150_000_000, files: 1 } }))
  startInspectionImport(
    @Req() request: AuthenticatedRequest,
    @Param('inspectionId') id: string,
    @UploadedFile() file?: UploadedReport,
  ) {
    return this.inspectionImports.start(request.user, id, file);
  }

  /**
   * The import attached to this inspection, or null.
   *
   * Lets a page that did not start the import still show it. Without this the
   * job id existed only inside the dialog that created it, so closing the
   * dialog looked like abandoning the work even though both phases run
   * detached and finish regardless.
   */
  @Get('inspections/:inspectionId/inspection-import')
  @ApiTags(INSPECTION_IMPORT_TAG)
  @RequirePermissions('inspections:manage')
  activeInspectionImport(
    @Req() request: AuthenticatedRequest,
    @Param('inspectionId') id: string,
  ) {
    return this.inspectionImports.activeJob(request.user, id);
  }

  /**
   * Every import still working, anywhere in the organization.
   *
   * Declared before `:jobId` on purpose — Nest matches routes in order, and a
   * parameter segment would otherwise swallow `running` and look it up as a
   * job id.
   */
  @Get('inspection-imports/running')
  @ApiTags(INSPECTION_IMPORT_TAG)
  @RequirePermissions('inspections:manage')
  runningInspectionImports(@Req() request: AuthenticatedRequest) {
    return this.inspectionImports.runningJobs(request.user);
  }

  /** Progress, and the parsed report once there is one. Polled by the console. */
  @Get('inspection-imports/:jobId')
  @ApiTags(INSPECTION_IMPORT_TAG)
  @RequirePermissions('inspections:manage')
  inspectionImportJob(@Req() request: AuthenticatedRequest, @Param('jobId') id: string) {
    return this.inspectionImports.job(request.user, id);
  }

  /** Write the read report in, once somebody has looked at what it found. */
  @Post('inspection-imports/:jobId/commit')
  @ApiTags(INSPECTION_IMPORT_TAG)
  @RequirePermissions('inspections:manage')
  commitInspectionImport(
    @Req() request: AuthenticatedRequest,
    @Param('jobId') id: string,
    @Body() body: CommitInspectionImportDto,
  ) {
    return this.inspectionImports.commit(request.user, id, body.mode);
  }

  @Get('floor-plans/:floorPlanId/content')
  @ApiTags(FLOOR_PLAN_TAG)
  @RequirePermissions('properties:read')
  @Header('Cache-Control', 'private, no-store')
  async floorPlanContent(@Req() request: AuthenticatedRequest, @Param('floorPlanId') id: string) {
    const file = await this.floorPlans.content(request.user, id);
    return new StreamableFile(file.bytes, {
      type: file.mimeType,
      disposition: `inline; filename="${file.fileName}"`,
    });
  }
  /** Poll target for the extraction started by POST .../extract. */
  @Get('floor-plans/:floorPlanId/extraction-jobs/:jobId')
  @ApiTags(FLOOR_PLAN_TAG)
  @RequirePermissions('properties:manage')
  floorPlanExtractionJob(
    @Req() request: AuthenticatedRequest,
    @Param('floorPlanId') floorPlanId: string,
    @Param('jobId') jobId: string,
  ) {
    return this.floorPlans.extractionJob(request.user, floorPlanId, jobId);
  }
  @Post('floor-plans/:floorPlanId/extract')
  @ApiTags(FLOOR_PLAN_TAG)
  @RequirePermissions('properties:manage')
  extractFloorPlan(@Req() request: AuthenticatedRequest, @Param('floorPlanId') id: string) {
    return this.floorPlans.extract(request.user, id);
  }
  @Post('floor-plans/:floorPlanId/retry-missing-markers')
  @ApiTags(FLOOR_PLAN_TAG)
  @RequirePermissions('properties:manage')
  retryMissingMarkers(@Req() request: AuthenticatedRequest, @Param('floorPlanId') id: string) {
    return this.floorPlans.retryMissingMarkers(request.user, id);
  }
  // Coverage checklist for one area. Read is `properties:read` because a
  // supervisor may need to see what technicians are asked to cover without
  // being able to change it.
  @Get('property-areas/:areaId/checklist')
  @RequirePermissions('properties:read')
  areaChecklist(@Req() request: AuthenticatedRequest, @Param('areaId') id: string) {
    return this.floorPlans.areaChecklist(request.user, id);
  }
  /**
   * The short list an occupied visit asks instead of the room checklist above.
   *
   * Not addressed by area, because it is not stored by area: it is the same two
   * questions in every room, held once for the organization with a null area.
   * The route above therefore cannot return it — it matches on
   * `propertyAreaId` — and until this existed the console showed the room list
   * as though it were the only one, which is exactly how a reader concluded an
   * occupied visit still asks nine questions about a bathroom.
   *
   * Read-only on purpose. Editing one organization-wide list from a dialog
   * titled after a single area would let somebody change every property while
   * believing they had changed one room.
   */
  @Get('checklists/occupied')
  @RequirePermissions('properties:read')
  occupiedChecklist(@Req() request: AuthenticatedRequest) {
    return this.floorPlans.occupiedChecklist(request.user);
  }
  @Post('property-areas/:areaId/checklist')
  @RequirePermissions('properties:manage')
  createChecklistItem(
    @Req() request: AuthenticatedRequest,
    @Param('areaId') id: string,
    @Body() body: CreateAreaChecklistItemDto,
  ) {
    return this.floorPlans.createChecklistItem(request.user, id, body);
  }
  @Patch('checklist-items/:itemId')
  @RequirePermissions('properties:manage')
  updateChecklistItem(
    @Req() request: AuthenticatedRequest,
    @Param('itemId') id: string,
    @Body() body: UpdateAreaChecklistItemDto,
  ) {
    return this.floorPlans.updateChecklistItem(request.user, id, body);
  }
  @Delete('checklist-items/:itemId')
  @RequirePermissions('properties:manage')
  archiveChecklistItem(@Req() request: AuthenticatedRequest, @Param('itemId') id: string) {
    return this.floorPlans.archiveChecklistItem(request.user, id);
  }

  @Get('properties/:propertyId/areas')
  @RequirePermissions('properties:read')
  propertyAreas(@Req() request: AuthenticatedRequest, @Param('propertyId') id: string) {
    return this.floorPlans.areas(request.user, id);
  }
  @Post('properties/:propertyId/areas')
  @RequirePermissions('properties:manage')
  createPropertyArea(
    @Req() request: AuthenticatedRequest,
    @Param('propertyId') id: string,
    @Body() body: CreatePropertyAreaDto,
  ) {
    return this.floorPlans.createArea(request.user, id, body);
  }
  @Post('properties/:propertyId/areas/fallback')
  @RequirePermissions('properties:manage')
  createFallbackPropertyArea(
    @Req() request: AuthenticatedRequest,
    @Param('propertyId') id: string,
  ) {
    return this.floorPlans.createFallbackArea(request.user, id);
  }
  @Patch('property-areas/:areaId')
  @RequirePermissions('properties:manage')
  updatePropertyArea(
    @Req() request: AuthenticatedRequest,
    @Param('areaId') id: string,
    @Body() body: UpdatePropertyAreaDto,
  ) {
    return this.floorPlans.updateArea(request.user, id, body);
  }
  @Patch('property-areas/:areaId/marker')
  @ApiTags(FLOOR_PLAN_TAG)
  @RequirePermissions('properties:manage')
  updateAreaMarker(
    @Req() request: AuthenticatedRequest,
    @Param('areaId') id: string,
    @Body() body: UpdateAreaMarkerDto,
  ) {
    return this.floorPlans.updateAreaMarker(request.user, id, body);
  }
  /**
   * `properties:delete-areas` rather than `properties:manage`.
   *
   * Managing a layout means correcting it; this erases part of it, and there is
   * no restore. An area any inspection has used is refused outright, so what
   * this reaches is the plan future inspections are copied from — which is
   * exactly what somebody clearing mock areas needs and exactly what nobody
   * else should hold. Archive stays on `properties:manage`: it hides an area
   * without destroying it.
   */
  @Delete('property-areas/:areaId')
  @RequirePermissions('properties:delete-areas')
  deletePropertyArea(@Req() request: AuthenticatedRequest, @Param('areaId') id: string) {
    return this.floorPlans.deleteArea(request.user, id);
  }
  @Post('property-areas/:areaId/reject')
  @RequirePermissions('properties:manage')
  rejectPropertyArea(
    @Req() request: AuthenticatedRequest,
    @Param('areaId') id: string,
    @Body() body: RejectPropertyAreaDto,
  ) {
    return this.floorPlans.rejectArea(request.user, id, body.reason);
  }
  @Post('property-areas/:areaId/archive')
  @RequirePermissions('properties:manage')
  archivePropertyArea(@Req() request: AuthenticatedRequest, @Param('areaId') id: string) {
    return this.floorPlans.archiveArea(request.user, id);
  }
  /** Same permission as the single delete, and for the same reason. */
  @Post('properties/:propertyId/areas/delete')
  @RequirePermissions('properties:delete-areas')
  deletePropertyAreas(
    @Req() request: AuthenticatedRequest,
    @Param('propertyId') id: string,
    @Body() body: DeletePropertyAreasDto,
  ) {
    return this.floorPlans.deleteAreas(request.user, id, body.areaIds);
  }
  @Post('properties/:propertyId/areas/approve')
  @RequirePermissions('properties:manage')
  approvePropertyAreas(
    @Req() request: AuthenticatedRequest,
    @Param('propertyId') id: string,
    @Body() body: ApprovePropertyAreasDto,
  ) {
    return this.floorPlans.approveAreas(request.user, id, body.areaIds);
  }
  @Get('units/:unitId')
  @RequirePermissions('properties:read')
  unit(@Req() request: AuthenticatedRequest, @Param('unitId') id: string) {
    return this.service.unit(request.user, id);
  }
  @Get('units/:unitId/leases')
  @RequirePermissions('properties:read')
  leases(
    @Req() request: AuthenticatedRequest,
    @Param('unitId') id: string,
    @Query() query: LeaseListQueryDto,
  ) {
    return this.service.leases(request.user, id, query);
  }

  @Get('work-orders/maintenance-statuses')
  @RequirePermissions('inspections:read')
  workOrderMaintenanceStatuses(@Req() request: AuthenticatedRequest) {
    return this.service.workOrderMaintenanceStatuses(request.user);
  }

  @Get('inspections')
  @RequirePermissions('inspections:read')
  inspections(@Req() request: AuthenticatedRequest, @Query() query: InspectionListQueryDto) {
    return this.service.inspections(request.user, query);
  }
  @Post('inspections')
  @RequirePermissions('inspections:manage')
  createInspection(@Req() request: AuthenticatedRequest, @Body() body: CreateAdminInspectionDto) {
    return this.service.createInspection(request.user, body);
  }
  /**
   * The Schedule's small window with "Send to Jobber" off (2026-12-16): a
   * maintenance job kept in this app. Nothing is asked of Jobber. The body is
   * checked by the shared schema, as the window's Jobber save is.
   */
  @Post('schedule/jobs')
  @RequirePermissions('inspections:manage')
  createScheduleJob(@Req() request: AuthenticatedRequest, @Body() body: Record<string, unknown>) {
    return this.service.createScheduleJob(request.user, body);
  }
  /** A job and every inspection ticked in it, in one booking (2026-11-20). */
  @Post('jobs')
  @RequirePermissions('inspections:manage')
  createJob(@Req() request: AuthenticatedRequest, @Body() body: CreateAdminJobDto) {
    return this.service.createJob(request.user, body);
  }
  /** The number a new job would be given now. Declared before `:jobId`, which would swallow it. */
  @Get('jobs/next-number')
  @RequirePermissions('inspections:manage')
  nextJobNumber(@Req() request: AuthenticatedRequest) {
    return this.service.nextJobNumber(request.user);
  }
  @Get('jobs/:jobId')
  @RequirePermissions('inspections:read')
  job(@Req() request: AuthenticatedRequest, @Param('jobId', ParseUUIDPipe) id: string) {
    return this.service.job(request.user, id);
  }
  /** More inspections on a job's day, for its technician (the job page's Add work). */
  @Post('jobs/:jobId/work')
  @RequirePermissions('inspections:manage')
  addJobWork(
    @Req() request: AuthenticatedRequest,
    @Param('jobId', ParseUUIDPipe) id: string,
    @Body() body: AddJobWorkDto,
  ) {
    return this.service.addJobWork(request.user, id, body);
  }
  /** An inspection nobody has started, taken off its job: cancelled, with the job as the reason. */
  @Post('jobs/:jobId/work/:inspectionId/take-off')
  @RequirePermissions('inspections:manage')
  takeOffJobWork(
    @Req() request: AuthenticatedRequest,
    @Param('jobId', ParseUUIDPipe) id: string,
    @Param('inspectionId', ParseUUIDPipe) inspectionId: string,
  ) {
    return this.service.takeOffJobWork(request.user, id, inspectionId);
  }
  /** What a Jobber booking can start from. Declared before `:inspectionId`, which would swallow it. */
  @Get('inspections/jobber-booking-context')
  @RequirePermissions('inspections:manage')
  jobberBookingContext(@Req() request: AuthenticatedRequest, @Query() query: JobberBookingContextQueryDto) {
    return this.service.jobberBookingContext(request.user, query);
  }
  @Get('inspections/:inspectionId')
  @RequirePermissions('inspections:read')
  inspection(@Req() request: AuthenticatedRequest, @Param('inspectionId') id: string) {
    return this.service.inspection(request.user, id);
  }
  /** The visit's title and Details, edited here and pushed to Jobber. */
  @Patch('inspections/:inspectionId/jobber-visit')
  @RequirePermissions('inspections:manage')
  updateJobberVisit(
    @Req() request: AuthenticatedRequest,
    @Param('inspectionId') id: string,
    @Body() body: UpdateJobberVisitDto,
  ) {
    return this.service.updateJobberVisit(request.user, id, body);
  }
  @Get('inspections/:inspectionId/media')
  @RequirePermissions('inspections:read')
  inspectionMedia(@Req() request: AuthenticatedRequest, @Param('inspectionId') id: string) {
    return this.service.inspectionMedia(request.user, id);
  }
  @Get('media/:mediaId/content')
  @RequirePermissions('inspections:read')
  @Header('Cache-Control', 'private, no-store')
  async mediaContent(@Req() request: AuthenticatedRequest, @Param('mediaId') id: string) {
    const file = await this.service.mediaContent(request.user, id);
    return new StreamableFile(file.bytes, {
      type: file.mimeType,
      disposition: `inline; filename="${file.fileName}"`,
    });
  }
  @Get('media/:mediaId/playback')
  @RequirePermissions('inspections:read')
  mediaPlayback(@Req() request: AuthenticatedRequest, @Param('mediaId') id: string) {
    return this.service.mediaPlaybackUrl(request.user, id);
  }
  @Get('inspections/:inspectionId/photos')
  @RequirePermissions('inspections:read')
  inspectionPhotos(@Req() request: AuthenticatedRequest, @Param('inspectionId') id: string) {
    return this.service.inspectionPhotos(request.user, id);
  }
  @Get('photos/:photoId/content')
  @RequirePermissions('inspections:read')
  @Header('Cache-Control', 'private, no-store')
  async photoContent(
    @Req() request: AuthenticatedRequest,
    @Param('photoId') id: string,
    /** Bounded gallery variant; omit for the full-resolution original. */
    @Query('w') width?: string,
  ) {
    const file = await this.service.photoContent(
      request.user,
      id,
      width ? Number(width) : undefined,
    );
    return new StreamableFile(file.bytes, {
      type: file.mimeType,
      disposition: `inline; filename="${file.fileName}"`,
    });
  }
  @Get('inspections/:inspectionId/findings')
  @RequirePermissions('inspections:read', 'findings:read')
  inspectionFindings(
    @Req() request: AuthenticatedRequest,
    @Param('inspectionId') id: string,
    @Query() query: AdminFindingsQueryDto,
  ) {
    return this.service.findings(request.user, id, query);
  }
  @Post('findings/:findingId/approve')
  @RequirePermissions('findings:review')
  approveFinding(
    @Req() request: AuthenticatedRequest,
    @Param('findingId') id: string,
    @Body() body: FindingReviewDto,
  ) {
    return this.service.reviewFinding(request.user, id, 'APPROVED', body.reason);
  }
  @Post('findings/:findingId/reject')
  @RequirePermissions('findings:review')
  rejectFinding(
    @Req() request: AuthenticatedRequest,
    @Param('findingId') id: string,
    @Body() body: FindingRejectDto,
  ) {
    return this.service.reviewFinding(request.user, id, 'REJECTED', body.reason, body.reasonCode);
  }
  /** Add what the AI missed, as an approved finding of the area. */
  @Post('inspections/:inspectionId/areas/:areaId/findings')
  @RequirePermissions('findings:review')
  addFinding(
    @Req() request: AuthenticatedRequest,
    @Param('inspectionId', new ParseUUIDPipe()) inspectionId: string,
    @Param('areaId', new ParseUUIDPipe()) areaId: string,
    @Body() body: CreateFindingDto,
  ) {
    return this.service.addFinding(request.user, inspectionId, areaId, body);
  }
  @Post('findings/:findingId/edit')
  @RequirePermissions('findings:review')
  editFinding(
    @Req() request: AuthenticatedRequest,
    @Param('findingId') id: string,
    @Body() body: FindingEditDto,
  ) {
    return this.service.editFinding(request.user, id, body);
  }
  @Post('inspections/:inspectionId/report-shares')
  @RequirePermissions('reports:share')
  createReportShare(
    @Req() request: AuthenticatedRequest,
    @Param('inspectionId') id: string,
    @Body() body: CreateReportShareDto,
  ) {
    return this.reportShares.createShare(
      request.user,
      id,
      body.recipientEmail,
      body.kind === 'COMPARISON' ? ReportShareKind.COMPARISON : ReportShareKind.INSPECTION,
    );
  }
  /**
   * The job's report, for whoever can read the job. Same permission as reading
   * the comparison report: it is the same record, laid out for a person.
   */
  @Post('inspections/:inspectionId/report-preview')
  @RequirePermissions('inspections:read')
  openReport(
    @Req() request: AuthenticatedRequest,
    @Param('inspectionId') id: string,
    // A move-in's second report, for the office; anything else is the report.
    @Query('variant') variant?: string,
  ) {
    return this.reportShares.openReport(request.user, id, variant === 'NEEDS_REVIEW');
  }
  /** `kind` narrows the list to one document's links; absent, every link. */
  @Get('inspections/:inspectionId/report-shares')
  @RequirePermissions('reports:share')
  listReportShares(
    @Req() request: AuthenticatedRequest,
    @Param('inspectionId') id: string,
    @Query('kind') kind?: string,
  ) {
    return this.reportShares.listShares(
      request.user,
      id,
      kind === 'COMPARISON'
        ? ReportShareKind.COMPARISON
        : kind === 'INSPECTION'
          ? ReportShareKind.INSPECTION
          : undefined,
    );
  }
  @Delete('report-shares/:shareId')
  @RequirePermissions('reports:share')
  revokeReportShare(@Req() request: AuthenticatedRequest, @Param('shareId') id: string) {
    return this.reportShares.revokeShare(request.user, id);
  }
  @Get('inspections/:inspectionId/audit')
  @RequirePermissions('inspections:read')
  inspectionAudit(
    @Req() request: AuthenticatedRequest,
    @Param('inspectionId') id: string,
    @Query() query: AuditListQueryDto,
  ) {
    return this.service.inspectionAudit(request.user, id, query);
  }
  /**
   * The tenant to call and the way in at the job's property, from this app's
   * own copies (2026-12-17). For whoever may read the job, codes included:
   * the office's answer to who sees them was "the user and technician".
   */
  @Get('inspections/:inspectionId/on-file')
  @RequirePermissions('inspections:read')
  inspectionOnFile(@Req() request: AuthenticatedRequest, @Param('inspectionId') id: string) {
    return this.service.inspectionOnFile(request.user, id);
  }
  @Get('inspections/:inspectionId/work-order')
  @RequirePermissions('inspections:read')
  inspectionWorkOrder(@Req() request: AuthenticatedRequest, @Param('inspectionId') id: string) {
    return this.service.inspectionWorkOrder(request.user, id);
  }
  @Patch('inspections/:inspectionId')
  @RequirePermissions('inspections:manage')
  updateInspection(
    @Req() request: AuthenticatedRequest,
    @Param('inspectionId') id: string,
    @Body() body: UpdateAdminInspectionDto,
  ) {
    return this.service.updateInspection(request.user, id, body);
  }
  /**
   * Close an inspection the technician never submitted.
   *
   * `inspections:finalize` rather than `:manage`, because this is the same
   * class of decision as finalizing — it ends the work — even though it
   * deliberately does not freeze the evidence.
   */
  @Post('inspections/:inspectionId/complete')
  @RequirePermissions('inspections:finalize')
  completeInspection(
    @Req() request: AuthenticatedRequest,
    @Param('inspectionId') id: string,
    @Body() body: CompleteInspectionDto,
  ) {
    return this.service.completeInspection(request.user, id, body);
  }
  @Post('inspections/:inspectionId/finalize')
  @RequirePermissions('inspections:finalize')
  finalizeInspection(
    @Req() request: AuthenticatedRequest,
    @Param('inspectionId') id: string,
    @Body() body: FinalizeInspectionDto,
  ) {
    return this.service.finalizeInspection(request.user, id, body);
  }
  @Post('inspections/:inspectionId/mark-tbd')
  @RequirePermissions('inspections:manage')
  markInspectionTbd(
    @Req() request: AuthenticatedRequest,
    @Param('inspectionId') id: string,
    @Body() body: InspectionTbdDto,
  ) {
    return this.service.markInspectionTbd(request.user, id, body);
  }
  @Post('inspections/:inspectionId/require-follow-up')
  @RequirePermissions('inspections:manage')
  requireInspectionFollowUp(
    @Req() request: AuthenticatedRequest,
    @Param('inspectionId') id: string,
    @Body() body: InspectionFollowUpDto,
  ) {
    return this.service.requireInspectionFollowUp(request.user, id, body);
  }
  @Post('inspections/:inspectionId/under-review')
  @RequirePermissions('inspections:manage')
  markInspectionUnderReview(
    @Req() request: AuthenticatedRequest,
    @Param('inspectionId') id: string,
    @Body() body: InspectionUnderReviewDto,
  ) {
    return this.service.markInspectionUnderReview(request.user, id, body);
  }
  /**
   * Gated on `inspections:finalize`, not `inspections:manage`, because this can
   * reverse a finalization. The permission that closes an inspection is the one
   * that may reopen it.
   */
  /**
   * Ask the technician for more evidence in one area.
   *
   * `inspections:manage`, not `inspections:finalize`: this sends work back to
   * the field, which is ordinary review traffic — it does not reverse a
   * finalization the way reopen can.
   */
  @Post('inspections/:inspectionId/evidence-requests')
  @ApiTags(AREA_EVIDENCE_TAG)
  @RequirePermissions('inspections:manage')
  createEvidenceRequest(
    @Req() request: AuthenticatedRequest,
    @Param('inspectionId') id: string,
    @Body() body: CreateEvidenceRequestDto,
  ) {
    return this.service.createEvidenceRequest(request.user, id, body);
  }
  @Get('inspections/:inspectionId/evidence-requests')
  @ApiTags(AREA_EVIDENCE_TAG)
  @RequirePermissions('inspections:read')
  evidenceRequests(@Req() request: AuthenticatedRequest, @Param('inspectionId') id: string) {
    return this.service.evidenceRequests(request.user, id);
  }
  /**
   * The office adds a photograph to an area itself, instead of asking the
   * technician to go back for it. One file a call; held in memory, as the
   * floor-plan upload is, and capped at the size the phone's photos are.
   */
  @Post('inspections/:inspectionId/areas/:areaId/photos')
  @ApiTags(AREA_EVIDENCE_TAG)
  @RequirePermissions('inspections:manage')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 30_000_000, files: 1 } }))
  uploadOfficePhoto(
    @Req() request: AuthenticatedRequest,
    @Param('inspectionId') id: string,
    @Param('areaId') areaId: string,
    @Body() body: OfficePhotoUploadDto,
    @UploadedFile() file?: UploadedOfficePhoto,
  ) {
    return this.service.uploadOfficePhoto(request.user, id, areaId, body, file);
  }
  /**
   * The title and date the report prints, corrected by the office with a
   * reason (2026-12-15). The visit and Jobber are not touched.
   */
  @Patch('inspections/:inspectionId/report-details')
  @RequirePermissions('inspections:manage')
  updateReportDetails(
    @Req() request: AuthenticatedRequest,
    @Param('inspectionId') id: string,
    @Body() body: InspectionReportDetailsDto,
  ) {
    return this.service.updateReportDetails(request.user, id, body);
  }
  /**
   * Takes a photograph off an inspection, with the reason. The file is kept in
   * storage and the history says where, so nothing is destroyed.
   */
  @Post('inspections/:inspectionId/photos/:photoId/remove')
  @ApiTags(AREA_EVIDENCE_TAG)
  @RequirePermissions('inspections:manage')
  removePhoto(
    @Req() request: AuthenticatedRequest,
    @Param('inspectionId') id: string,
    @Param('photoId') photoId: string,
    @Body() body: RemovePhotoDto,
  ) {
    return this.service.removePhoto(request.user, id, photoId, body);
  }
  /** Puts another photograph in a photograph's place: same area, row and finding. */
  @Post('inspections/:inspectionId/photos/:photoId/replace')
  @ApiTags(AREA_EVIDENCE_TAG)
  @RequirePermissions('inspections:manage')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 30_000_000, files: 1 } }))
  replacePhoto(
    @Req() request: AuthenticatedRequest,
    @Param('inspectionId') id: string,
    @Param('photoId') photoId: string,
    @Body() body: ReplacePhotoDto,
    @UploadedFile() file?: UploadedOfficePhoto,
  ) {
    return this.service.replacePhoto(request.user, id, photoId, body, file);
  }
  @Delete('evidence-requests/:requestId')
  @ApiTags(AREA_EVIDENCE_TAG)
  @RequirePermissions('inspections:manage')
  cancelEvidenceRequest(@Req() request: AuthenticatedRequest, @Param('requestId') id: string) {
    return this.service.cancelEvidenceRequest(request.user, id);
  }
  @Post('inspections/:inspectionId/reopen')
  @RequirePermissions('inspections:finalize')
  reopenInspection(
    @Req() request: AuthenticatedRequest,
    @Param('inspectionId') id: string,
    @Body() body: ReopenInspectionDto,
  ) {
    return this.service.reopenInspection(request.user, id, body);
  }
  /**
   * Area-first evidence index: counts and status for every area, no media.
   * The review screen loads this first and fetches one area's evidence on open.
   */
  @Get('inspections/:inspectionId/area-evidence-summary')
  @ApiTags(AREA_EVIDENCE_TAG)
  @RequirePermissions('inspections:read')
  areaEvidenceSummary(@Req() request: AuthenticatedRequest, @Param('inspectionId') id: string) {
    return this.areaEvidence.summary(request.user, id);
  }
  @Get('inspections/:inspectionId/areas/:areaId/evidence')
  @ApiTags(AREA_EVIDENCE_TAG)
  @RequirePermissions('inspections:read')
  areaEvidenceDetail(
    @Req() request: AuthenticatedRequest,
    @Param('inspectionId') inspectionId: string,
    @Param('areaId') areaId: string,
  ) {
    return this.areaEvidence.areaEvidence(request.user, inspectionId, areaId);
  }
  @Get('inspections/:inspectionId/areas')
  @RequirePermissions('inspections:read')
  inspectionAreas(@Req() request: AuthenticatedRequest, @Param('inspectionId') id: string) {
    return this.service.inspectionAreas(request.user, id);
  }
  /**
   * Records how one checklist item was found, during review.
   *
   * `inspections:manage` rather than `:read`, because this writes to the record
   * the report prints from. PUT, not PATCH: the body is the item's complete
   * assessment, so clearing a control clears it on the server.
   */
  /** Every area's summary on one page: the "Summaries of all areas" tab. */
  @Get('inspections/:inspectionId/recording-summaries')
  @RequirePermissions('inspections:read')
  inspectionRecordingSummaries(
    @Req() request: AuthenticatedRequest,
    @Param('inspectionId') inspectionId: string,
  ) {
    return this.summaries().listForInspection(request.user.organizationId, inspectionId);
  }
  /**
   * Summarize every room's recordings for the report, in the background.
   * `inspections:manage`: it rewrites what the report prints under each room.
   */
  @Post('inspections/:inspectionId/recording-summary')
  @RequirePermissions('inspections:manage')
  @HttpCode(202)
  summarizeInspectionRecordings(
    @Req() request: AuthenticatedRequest,
    @Param('inspectionId') inspectionId: string,
  ) {
    return this.summaries().queueInspection(
      request.user.organizationId,
      inspectionId,
      request.user.id,
      'REVIEWER',
    );
  }
  /** The same for one room, answered with its summary when it is done. */
  @Post('inspections/:inspectionId/areas/:areaId/recording-summary')
  @RequirePermissions('inspections:manage')
  @HttpCode(200)
  summarizeAreaRecordings(
    @Req() request: AuthenticatedRequest,
    @Param('inspectionId') inspectionId: string,
    @Param('areaId') areaId: string,
  ) {
    return this.summaries().summarizeArea(
      request.user.organizationId,
      inspectionId,
      areaId,
      request.user.id,
    );
  }
  /**
   * Marks one of the room's actions repaired after the walkthrough, or takes
   * the mark back. `inspections:manage`: it changes what the report prints.
   */
  @Put('inspections/:inspectionId/areas/:areaId/recording-summary/repaired')
  @RequirePermissions('inspections:manage')
  markRecordingActionRepaired(
    @Req() request: AuthenticatedRequest,
    @Param('inspectionId') inspectionId: string,
    @Param('areaId') areaId: string,
    @Body() body: RecordingActionRepairDto,
  ) {
    return this.summaries().markActionRepaired(
      request.user.organizationId,
      inspectionId,
      areaId,
      { id: request.user.id, displayName: request.user.displayName },
      body,
    );
  }
  /**
   * Fill every room's unticked condition rows from the narration, in the
   * background. Same permission as ticking them by hand: it writes to the
   * record the report prints from. Never replaces a person's answer.
   */
  @Post('inspections/:inspectionId/checklist-prefill')
  @RequirePermissions('inspections:manage')
  @HttpCode(202)
  prefillInspectionChecklist(
    @Req() request: AuthenticatedRequest,
    @Param('inspectionId') inspectionId: string,
  ) {
    return this.prefill().queueInspection(
      request.user.organizationId,
      inspectionId,
      request.user.id,
      'REVIEWER',
    );
  }
  /** The same for one room, answered when it is done. */
  @Post('inspections/:inspectionId/areas/:areaId/checklist-prefill')
  @RequirePermissions('inspections:manage')
  @HttpCode(200)
  prefillAreaChecklist(
    @Req() request: AuthenticatedRequest,
    @Param('inspectionId') inspectionId: string,
    @Param('areaId') areaId: string,
  ) {
    return this.prefill().fillArea(
      request.user.organizationId,
      inspectionId,
      areaId,
      request.user.id,
    );
  }
  @Put('inspections/:inspectionId/areas/:areaId/checklist/:itemId')
  @RequirePermissions('inspections:manage')
  recordAreaChecklistItem(
    @Req() request: AuthenticatedRequest,
    @Param('inspectionId') inspectionId: string,
    @Param('areaId') areaId: string,
    @Param('itemId') itemId: string,
    @Body() body: AdminChecklistAssessmentDto,
  ) {
    return this.areaEvidence.recordChecklistItem(request.user, inspectionId, areaId, itemId, body);
  }
  /**
   * Marks an area reviewed (PUT) or takes the mark back (DELETE).
   *
   * `findings:review`, the permission that decides findings: this is the same
   * reviewer's judgement about the same evidence, and it is audited.
   */
  @Put('inspections/:inspectionId/areas/:areaId/review')
  @ApiTags(AREA_EVIDENCE_TAG)
  @RequirePermissions('findings:review')
  markAreaReviewed(
    @Req() request: AuthenticatedRequest,
    @Param('inspectionId') inspectionId: string,
    @Param('areaId') areaId: string,
  ) {
    return this.areaEvidence.setAreaReviewed(request.user, inspectionId, areaId, true);
  }
  @Delete('inspections/:inspectionId/areas/:areaId/review')
  @ApiTags(AREA_EVIDENCE_TAG)
  @RequirePermissions('findings:review')
  withdrawAreaReview(
    @Req() request: AuthenticatedRequest,
    @Param('inspectionId') inspectionId: string,
    @Param('areaId') areaId: string,
  ) {
    return this.areaEvidence.setAreaReviewed(request.user, inspectionId, areaId, false);
  }
  /**
   * Adds approved property areas to an inspection already under way.
   *
   * `inspections:manage`, the same permission as assigning and reopening: this
   * changes what a technician is expected to walk, which is the same kind of
   * decision. `inspections:read` would let anyone who can view the queue add
   * work to someone else's day.
   */
  @Post('inspections/:inspectionId/areas')
  @RequirePermissions('inspections:manage')
  addInspectionAreas(
    @Req() request: AuthenticatedRequest,
    @Param('inspectionId') id: string,
    @Body() body: AddInspectionAreasDto,
  ) {
    return this.service.addInspectionAreas(request.user, id, body);
  }
  @Post('inspections/:inspectionId/merge-areas')
  @RequirePermissions('inspections:manage')
  mergeInspectionAreas(
    @Req() request: AuthenticatedRequest,
    @Param('inspectionId') id: string,
    @Body() body: MergeInspectionAreasDto,
  ) {
    return this.service.mergeInspectionAreas(request.user, id, body);
  }
  @Get('inspections/:inspectionId/comparison')
  @RequirePermissions('inspections:read')
  inspectionComparison(@Req() request: AuthenticatedRequest, @Param('inspectionId') id: string) {
    return this.comparison.get(request.user, id);
  }
  /**
   * The comparison as a printable document: both inspections side by side.
   *
   * Same permission as reading the comparison itself -- it is the same
   * information, laid out for a person rather than a list.
   */
  @Get('inspections/:inspectionId/comparison-report')
  @RequirePermissions('inspections:read')
  async inspectionComparisonReport(
    @Req() request: AuthenticatedRequest,
    @Param('inspectionId') id: string,
  ) {
    // Current first: the document is drawn from the stored comparison, which
    // follows the evidence only when it is read (`ComparisonService.current`).
    await this.comparison.current(request.user.organizationId, id);
    return this.comparisonReport.report(request.user, id);
  }
  @Get('charge-rules')
  @ApiTags(CHARGES_TAG)
  @RequirePermissions('charges:review')
  chargeRules(@Req() request: AuthenticatedRequest) {
    return this.charges.listRules(request.user);
  }
  @Post('charge-rules')
  @ApiTags(CHARGES_TAG)
  @RequirePermissions('charges:configure')
  upsertChargeRule(@Req() request: AuthenticatedRequest, @Body() body: ChargeRuleDto) {
    return this.charges.upsertRule(request.user, body);
  }
  @Get('inspections/:inspectionId/pets')
  @ApiTags(CHARGES_TAG)
  @RequirePermissions('charges:review')
  inspectionPets(@Req() request: AuthenticatedRequest, @Param('inspectionId') id: string) {
    return this.charges.listPets(request.user, id);
  }
  @Post('inspections/:inspectionId/pets/generate')
  @ApiTags(CHARGES_TAG)
  @RequirePermissions('charges:review')
  generatePetCandidates(@Req() request: AuthenticatedRequest, @Param('inspectionId') id: string) {
    return this.charges.generateCandidates(request.user, id);
  }
  @Post('pet-candidates/:candidateId/review')
  @ApiTags(CHARGES_TAG)
  @RequirePermissions('charges:review')
  reviewPetCandidate(
    @Req() request: AuthenticatedRequest,
    @Param('candidateId') id: string,
    @Body() body: PetCandidateReviewDto,
  ) {
    return this.charges.reviewCandidate(request.user, id, body);
  }
  @Get('inspections/:inspectionId/charges')
  @ApiTags(CHARGES_TAG)
  @RequirePermissions('charges:review')
  inspectionCharges(@Req() request: AuthenticatedRequest, @Param('inspectionId') id: string) {
    return this.charges.listCharges(request.user, id);
  }
  @Post('inspections/:inspectionId/charges/generate')
  @ApiTags(CHARGES_TAG)
  @RequirePermissions('charges:review')
  generateCharges(@Req() request: AuthenticatedRequest, @Param('inspectionId') id: string) {
    return this.charges.generateCharges(request.user, id);
  }
  @Post('inspections/:inspectionId/charges')
  @ApiTags(CHARGES_TAG)
  @RequirePermissions('charges:review')
  createCharge(
    @Req() request: AuthenticatedRequest,
    @Param('inspectionId') id: string,
    @Body() body: CreateChargeDto,
  ) {
    return this.charges.createCharge(request.user, id, body);
  }
  @Post('charges/:chargeId/review')
  @ApiTags(CHARGES_TAG)
  @RequirePermissions('charges:review')
  reviewCharge(
    @Req() request: AuthenticatedRequest,
    @Param('chargeId') id: string,
    @Body() body: ChargeReviewDto,
  ) {
    return this.charges.reviewCharge(request.user, id, body);
  }
  @Get('inspections/:inspectionId/charge-report')
  @ApiTags(CHARGES_TAG)
  @RequirePermissions('charges:review')
  chargeReport(@Req() request: AuthenticatedRequest, @Param('inspectionId') id: string) {
    return this.charges.report(request.user, id);
  }
  @Post('inspections/:inspectionId/assign')
  @RequirePermissions('inspections:assign')
  assign(
    @Req() request: AuthenticatedRequest,
    @Param('inspectionId') id: string,
    @Body() body: AssignmentDto,
  ) {
    return this.service.assign(request.user, id, body);
  }
  @Post('inspections/:inspectionId/reassign')
  @RequirePermissions('inspections:assign')
  reassign(
    @Req() request: AuthenticatedRequest,
    @Param('inspectionId') id: string,
    @Body() body: AssignmentDto,
  ) {
    return this.service.reassign(request.user, id, body);
  }
  /** Who did a finished visit, corrected; see `AdminService.changeDoneTechnician`. */
  @Post('inspections/:inspectionId/done-technician')
  @RequirePermissions('inspections:assign')
  changeDoneTechnician(
    @Req() request: AuthenticatedRequest,
    @Param('inspectionId') id: string,
    @Body() body: DoneTechnicianDto,
  ) {
    return this.service.changeDoneTechnician(request.user, id, body);
  }
  @Post('inspections/:inspectionId/unassign')
  @RequirePermissions('inspections:assign')
  unassign(
    @Req() request: AuthenticatedRequest,
    @Param('inspectionId') id: string,
    @Body() body: UnassignDto,
  ) {
    return this.service.unassign(request.user, id, body);
  }

  /**
   * Every technician's most recent position, for the map.
   *
   * Behind `technicians:locate`, not `technicians:read`. The same argument that
   * separated this from `inspections:read` applies one step further in: "see the
   * technician directory" and "watch where a named employee is right now" are
   * different decisions, and bundling them meant granting the first silently
   * granted the second.
   */
  @Get('technician-locations')
  @ApiTags(CONSOLE_MAP_TAG)
  @RequirePermissions('technicians:locate')
  technicianLocations(@Req() request: AuthenticatedRequest) {
    return this.locations.latestPositions(request.user);
  }

  /**
   * Every technician's phone: whether the app is open, when it last was, and
   * what the phone says about recording (2026-12-08).
   *
   * Beside the positions rather than in them, because a phone that has never
   * sent a position has no row there -- and that phone is the one the office
   * most needs a reason for. The same key as the positions: when a named
   * person's app was open is a fact of the same kind as where they were.
   */
  @Get('technician-phones')
  @ApiTags(CONSOLE_MAP_TAG)
  @RequirePermissions('technicians:locate')
  technicianPhones(@Req() request: AuthenticatedRequest) {
    return this.locations.phones(request.user);
  }

  /**
   * The organization's recent notifications, the same for every account.
   *
   * The same permission the realtime room is joined on, so the list cannot
   * show an account more than the live feed would have.
   */
  @Get('notifications')
  @RequirePermissions('inspections:read')
  notifications(@Req() request: AuthenticatedRequest) {
    return this.service.organizationNotifications(request.user);
  }

  /**
   * Every property that has been placed on the map.
   *
   * Behind `properties:read`, the same grant that lists them anywhere else: a
   * property's location is part of the property, not a separate secret, and it
   * is on the tenancy agreement long before it reaches this console.
   */
  /**
   * Set a property's own arrival and departure distances, and where it is when
   * the office says so itself.
   *
   * `properties:manage` rather than an inspections grant: this is a fact about
   * the property, set once and read by every visit to it afterwards. It does
   * decide what a technician is paid, which is why it is audited.
   */
  @Put('properties/:propertyId/geofence')
  @ApiTags(CONSOLE_MAP_TAG)
  @RequirePermissions('properties:manage')
  setPropertyGeofence(
    @Req() request: AuthenticatedRequest,
    @Param('propertyId') propertyId: string,
    @Body() body: SetPropertyGeofenceDto,
  ) {
    return this.propertyGeocoding.setGeofence(request.user, propertyId, body);
  }

  /** Where a technician stood at a property with no location on file becomes its location. */
  @Post('properties/:propertyId/location-from-stop')
  @ApiTags(CONSOLE_MAP_TAG)
  @RequirePermissions('properties:manage')
  locatePropertyFromStop(
    @Req() request: AuthenticatedRequest,
    @Param('propertyId') propertyId: string,
    @Body() body: LocatePropertyFromStopDto,
  ) {
    return this.propertyGeocoding.locateFromStop(request.user, propertyId, body.segmentId);
  }

  /** Back to the default distances. A position the office gave stays. */
  @Delete('properties/:propertyId/geofence')
  @ApiTags(CONSOLE_MAP_TAG)
  @RequirePermissions('properties:manage')
  clearPropertyGeofence(
    @Req() request: AuthenticatedRequest,
    @Param('propertyId') propertyId: string,
  ) {
    return this.propertyGeocoding.clearGeofence(request.user, propertyId);
  }

  @Get('property-locations')
  @ApiTags(CONSOLE_MAP_TAG)
  @RequirePermissions('properties:read')
  propertyLocations(@Req() request: AuthenticatedRequest) {
    return this.propertyGeocoding.positions(request.user);
  }

  @Get('assignments')
  @RequirePermissions('inspections:assign')
  assignments(@Req() request: AuthenticatedRequest, @Query() query: AssignmentListQueryDto) {
    return this.service.assignments(request.user, query);
  }
  @Get('technicians')
  @RequirePermissions('technicians:read')
  technicians(@Req() request: AuthenticatedRequest, @Query() query: TechnicianListQueryDto) {
    return this.service.technicians(request.user, query);
  }
  @Post('technicians')
  @RequirePermissions('technicians:provision')
  createTechnician(@Req() request: AuthenticatedRequest, @Body() body: CreateTechnicianDto) {
    return this.technicianProvisioning.create(request.user, body);
  }
  /**
   * Mail a technician a password reset link.
   *
   * Behind `technicians:provision` — the permission that already covers
   * issuing a technician their first temporary password. A reset link is the
   * same act performed again, so it belongs with that rather than with
   * `technicians:manage`, which is about activating and deactivating people.
   */
  /**
   * Let this technician into the console as well.
   *
   * Behind `users:manage`, not `technicians:provision`. The button lives on the
   * technician page, but the act is creating console access for somebody — the
   * same decision `POST /admin/access/users` makes, and it must not be reachable
   * by a permission that only covers issuing handset credentials.
   *
   * Grants the membership and no roles, so the person can sign in and do
   * nothing until an administrator assigns some. That second step is what
   * `users:manage` normally guards, and it stays guarded.
   */
  @Post('technicians/:technicianId/console-access')
  @RequirePermissions('users:manage')
  grantTechnicianConsoleAccess(
    @Req() request: AuthenticatedRequest,
    @Param('technicianId') id: string,
  ) {
    return this.access.grantConsoleAccess(request.user, id);
  }

  @Post('technicians/:technicianId/password-reset')
  @RequirePermissions('technicians:provision')
  sendTechnicianPasswordReset(
    @Req() request: AuthenticatedRequest,
    @Param('technicianId') id: string,
  ) {
    return this.passwordResets.sendForTechnician(request.user, id);
  }

  /**
   * A technician's day, ordered from where they are now.
   *
   * `technicians:locate`, the same key as the map: this reads a named person's
   * live position to decide where the route starts.
   *
   * `date` defaults to today. The schema stores a calendar day and no clock
   * value, so there is no narrower window to ask for.
   */
  /**
   * Who is working today and which properties are theirs, for the map panel.
   *
   * `technicians:read`, or `technicians:locate`: this says where named people
   * are expected to be, which is a fact about them. Either key, because the
   * technician map opens on `locate` alone and every other thing it reads --
   * positions, the route with its stops, the day's timeline -- answers to
   * `locate` (2026-12-09). A role holding `locate` without `read` got a map
   * of positions with an empty roster, which hides every one of them. The
   * Schedule's map still reads this on `read`.
   */
  @Get('map/assignments')
  @RequireAnyPermission('technicians:read', 'technicians:locate')
  async mapAssignments(@Req() request: AuthenticatedRequest, @Query('date') date?: string) {
    const day = businessDayFromQuery(date);
    /**
     * And what Jobber has on each person's day besides (the office,
     * 2026-12-03: "6 jobs on Jobber, on the technician map only 2"). Stored
     * visits only: no call to Jobber, and none of them joins a route.
     */
    const [roster, jobber] = await Promise.all([
      this.routes.assignmentsByTechnician(request.user.organizationId, day),
      this.jobberDays.jobberWorkByTechnician(request.user.organizationId, day),
    ]);
    return withJobberWork(roster, jobber);
  }

  /**
   * What a technician's day actually came to, read off their location trail.
   *
   * `technicians:locate`, the same key as the map and the route. This is the
   * strongest reading of a named person's movements in the system -- where they
   * were, for how long, and how long they drove between -- so it sits behind
   * the key that already governs looking at somebody's position rather than
   * behind the weaker `technicians:read`.
   *
   * `date` defaults to today, bounded in Texas rather than UTC.
   */
  @Get('technicians/:technicianId/timeline')
  @RequirePermissions('technicians:locate')
  technicianTimeline(
    @Req() request: AuthenticatedRequest,
    @Param('technicianId') id: string,
    @Query('date') date?: string,
  ) {
    return this.timelines.dayFor(request.user, id, businessDayFromQuery(date));
  }

  /**
   * Where they actually went that day, as lines for the map. Behind the same
   * `technicians:locate` as their live position (the office, 2026-10-02): a
   * path is the same fact about a person, kept for the day.
   */
  @Get('technicians/:technicianId/trail')
  @RequirePermissions('technicians:locate')
  technicianTrail(
    @Req() request: AuthenticatedRequest,
    @Param('technicianId') id: string,
    @Query('date') date?: string,
  ) {
    return this.timelines.trailFor(request.user, id, businessDayFromQuery(date));
  }

  /**
   * `follow=false` asks for the route as context -- the technician map's dashed
   * line for everybody not selected -- which is redrawn only when the day
   * changes. Anything else follows the technician as before.
   */
  @Get('technicians/:technicianId/route')
  @RequirePermissions('technicians:locate')
  technicianRoute(
    @Req() request: AuthenticatedRequest,
    @Param('technicianId') id: string,
    @Query('date') date?: string,
    @Query('follow') follow?: string,
  ) {
    return this.routes.planDay(request.user.organizationId, id, businessDayFromQuery(date), {
      follow: follow !== 'false',
    });
  }

  @Get('technicians/:technicianId')
  @RequirePermissions('technicians:read')
  technician(@Req() request: AuthenticatedRequest, @Param('technicianId') id: string) {
    return this.service.technician(request.user, id);
  }
  /**
   * Name, sign-in email and phone (`AccountProfileService`).
   *
   * Behind `technicians:manage`, the grant that already activates and deletes
   * these accounts. An account that also signs in to the console keeps its
   * email out of this permission's reach; the service refuses that change
   * unless the caller manages users too.
   */
  @Patch('technicians/:technicianId')
  @RequirePermissions('technicians:manage')
  async updateTechnicianProfile(
    @Req() request: AuthenticatedRequest,
    @Param('technicianId') id: string,
    @Body() body: UpdateProfileDto,
  ) {
    await this.profiles.update(request.user, id, 'TECHNICIAN', body);
    return this.service.technician(request.user, id);
  }

  @Patch('technicians/:technicianId/status')
  @RequirePermissions('technicians:manage')
  technicianStatus(
    @Req() request: AuthenticatedRequest,
    @Param('technicianId') id: string,
    @Body() body: TechnicianStatusDto,
  ) {
    return this.service.updateTechnicianStatus(request.user, id, body);
  }

  /**
   * What deleting this technician would cost. The ongoing-inspection count
   * drives the confirmation: those are released back to the unassigned pool,
   * and an administrator should know how many before agreeing to it.
   */
  @Get('technicians/:technicianId/deletion-preflight')
  @RequirePermissions('technicians:manage')
  technicianDeletionPreflight(
    @Req() request: AuthenticatedRequest,
    @Param('technicianId') id: string,
  ) {
    return this.profileDeletion.preflight(request.user, id, 'TECHNICIAN');
  }

  @Delete('technicians/:technicianId')
  @RequirePermissions('technicians:manage')
  deleteTechnician(@Req() request: AuthenticatedRequest, @Param('technicianId') id: string) {
    return this.profileDeletion.remove(request.user, id, 'TECHNICIAN');
  }

  /**
   * What technicians are qualified to do.
   *
   * Reading is `technicians:read` — a skill is part of the directory entry, and
   * anyone who may see who the technicians are may see what they do. Changing
   * one is `technicians:skills`, its own grant, because these decide who
   * scheduling is allowed to send to a job: quietly granting somebody a skill
   * puts them on work nobody chose them for.
   */
  @Get('technician-skills')
  @RequirePermissions('technicians:read')
  skillCatalog(@Req() request: AuthenticatedRequest, @Query() query: SkillCatalogQueryDto) {
    return this.skills.catalog(request.user, query.includeInactive === 'true');
  }

  @Post('technician-skills')
  @RequirePermissions('technicians:skills')
  createSkill(@Req() request: AuthenticatedRequest, @Body() body: TechnicianSkillDto) {
    return this.skills.createSkill(request.user, body);
  }

  @Patch('technician-skills/:skillId')
  @RequirePermissions('technicians:skills')
  updateSkill(
    @Req() request: AuthenticatedRequest,
    @Param('skillId') skillId: string,
    @Body() body: UpdateTechnicianSkillDto,
  ) {
    return this.skills.updateSkill(request.user, skillId, body);
  }

  @Get('technicians/:technicianId/skills')
  @RequirePermissions('technicians:read')
  technicianSkills(@Req() request: AuthenticatedRequest, @Param('technicianId') id: string) {
    return this.skills.technicianSkills(request.user, id);
  }

  @Post('technicians/:technicianId/skills')
  @RequirePermissions('technicians:skills')
  grantTechnicianSkill(
    @Req() request: AuthenticatedRequest,
    @Param('technicianId') id: string,
    @Body() body: GrantTechnicianSkillDto,
  ) {
    return this.skills.grant(request.user, id, body);
  }

  @Delete('technicians/:technicianId/skills/:skillId')
  @RequirePermissions('technicians:skills')
  revokeTechnicianSkill(
    @Req() request: AuthenticatedRequest,
    @Param('technicianId') id: string,
    @Param('skillId') skillId: string,
    @Body() body: RevokeTechnicianSkillDto,
  ) {
    return this.skills.revoke(request.user, id, skillId, body?.reason);
  }

  @Get('skill-requirements')
  @RequirePermissions('technicians:read')
  skillRequirements(@Req() request: AuthenticatedRequest) {
    return this.skills.requirements(request.user);
  }

  @Put('skill-requirements')
  @RequirePermissions('technicians:skills')
  setSkillRequirement(@Req() request: AuthenticatedRequest, @Body() body: SetSkillRequirementDto) {
    return this.skills.setRequirement(request.user, body);
  }

  @Delete('skill-requirements/:inspectionType/:skillId')
  @RequirePermissions('technicians:skills')
  removeSkillRequirement(
    @Req() request: AuthenticatedRequest,
    @Param('inspectionType', new ParseEnumPipe(InspectionType)) inspectionType: InspectionType,
    @Param('skillId') skillId: string,
  ) {
    return this.skills.removeRequirement(request.user, inspectionType, skillId);
  }

  /**
   * Permanently erase an inspection and all of its evidence.
   *
   * `inspections:delete` rather than `inspections:manage`: managing means
   * editing and cancelling, and cancelling is the reversible way to close an
   * inspection. This one cannot be undone, so it is grantable separately.
   */
  @Delete('inspections/:inspectionId')
  @RequirePermissions('inspections:delete')
  deleteInspection(@Req() request: AuthenticatedRequest, @Param('inspectionId') id: string) {
    return this.service.deleteInspection(request.user, id);
  }

  /**
   * Bulk erase.
   *
   * POST with the ids in the body rather than DELETE, matching
   * `properties/:propertyId/areas/delete` above: a DELETE carrying a body is
   * poorly supported by proxies and by `fetch`.
   *
   * `inspections/delete` cannot be shadowed by a route parameter — every other
   * POST under `inspections` carries a second segment (`/finalize`, `/assign`,
   * `/reopen`), so none of them matches a single-segment path.
   */
  @Post('inspections/delete')
  @RequirePermissions('inspections:delete')
  deleteInspections(@Req() request: AuthenticatedRequest, @Body() body: DeleteInspectionsDto) {
    return this.service.deleteInspections(request.user, body.inspectionIds);
  }

  @Get('integrations/providers/status')
  @RequirePermissions('integrations:read')
  providerStatus() {
    return this.service.providerStatus();
  }

  @Post('integrations/mail/test')
  @RequirePermissions('integrations:manage')
  testMail(@Body() body: TestMailDto) {
    return this.mailer.sendTest(body.recipientEmail.trim().toLowerCase());
  }

  @Get('ai/settings')
  @RequirePermissions('integrations:read')
  aiProviderSettings(@Req() request: AuthenticatedRequest) {
    return this.aiSettings.settings(request.user.organizationId);
  }

  @Patch('ai/settings/routing')
  @RequirePermissions('ai:configure')
  updateAiRouting(@Req() request: AuthenticatedRequest, @Body() body: UpdateAiRoutingDto) {
    return this.aiSettings.setActiveProvider(request.user, body.activeProvider);
  }

  @Patch('ai/settings/visual-review')
  @RequirePermissions('ai:configure')
  updateAiVisualReview(
    @Req() request: AuthenticatedRequest,
    @Body() body: UpdateAiVisualReviewDto,
  ) {
    return this.aiSettings.setVisualReview(request.user, body.enabled);
  }

  @Get('ai/guidance')
  @RequirePermissions('integrations:read')
  aiGuidance(@Req() request: AuthenticatedRequest) {
    return this.guidance.history(request.user.organizationId);
  }

  @Put('ai/guidance')
  @RequirePermissions('ai:configure')
  saveAiGuidance(@Req() request: AuthenticatedRequest, @Body() body: SaveAiGuidanceDto) {
    return this.guidance.save(request.user, body.text);
  }

  // Recordings to try draft rules on; a preview runs the analysis, so it is
  // gated as configuring the AI rather than reading settings.
  @Get('ai/guidance/samples')
  @RequirePermissions('ai:configure')
  aiGuidanceSamples(@Req() request: AuthenticatedRequest) {
    return this.guidance.samples(request.user.organizationId);
  }

  /**
   * Run the analysis on the recent recordings the office decided, under the
   * rules given, and score it against those decisions. Answers at once; the
   * run takes minutes and its progress is read below. One analysis per
   * recording is billed, so it is configuring the AI, not reading it.
   */
  @Post('ai/evaluations')
  @RequirePermissions('ai:configure')
  startAiEvaluation(@Req() request: AuthenticatedRequest, @Body() body: StartAiEvaluationDto) {
    return this.evaluations.start(request.user, body);
  }

  @Get('ai/evaluations')
  @RequirePermissions('integrations:read', 'findings:read')
  aiEvaluations(@Req() request: AuthenticatedRequest) {
    return this.evaluations.list(request.user.organizationId);
  }

  @Get('ai/evaluations/:runId')
  @RequirePermissions('integrations:read', 'findings:read')
  aiEvaluation(@Req() request: AuthenticatedRequest, @Param('runId', new ParseUUIDPipe()) id: string) {
    return this.evaluations.get(request.user.organizationId, id);
  }

  @Get('ai/scorecard')
  @RequirePermissions('integrations:read', 'findings:read')
  aiScorecard(@Req() request: AuthenticatedRequest, @Query() query: AiScorecardQueryDto) {
    return this.guidance.scorecard(request.user.organizationId, query.days ?? 90);
  }

  @Patch('ai/providers/:provider')
  @RequirePermissions('ai:configure')
  updateAiProvider(
    @Req() request: AuthenticatedRequest,
    @Param('provider', new ParseEnumPipe(AiProvider)) provider: AiProvider,
    @Body() body: UpdateAiProviderDto,
  ) {
    return this.aiSettings.updateProvider(request.user, provider, body);
  }

  @Post('ai/providers/:provider/validate')
  @RequirePermissions('ai:configure')
  validateAiProvider(
    @Req() request: AuthenticatedRequest,
    @Param('provider', new ParseEnumPipe(AiProvider)) provider: AiProvider,
  ) {
    return this.aiSettings.validateProvider(request.user, provider);
  }

  @Get('cache/status')
  @RequirePermissions('system:manage')
  cacheStatus() {
    return this.cache?.status() ?? { enabled: false, state: 'disabled' };
  }

  @Get('cache/metrics')
  @RequirePermissions('system:manage')
  cacheMetrics() {
    return this.cache?.metricSnapshot() ?? { hits: 0, misses: 0, hitRatio: 0 };
  }

  @Post('cache/invalidate')
  @RequirePermissions('system:manage')
  async invalidateCache(@Req() request: AuthenticatedRequest, @Body() body: CacheInvalidateDto) {
    const scope = body.resource === 'providerReadiness' ? 'global' : request.user.organizationId;
    await this.cacheInvalidation?.invalidate(body.resource, scope, {
      ...(body.query ?? {}),
      ...(body.id ? { id: body.id } : {}),
    });
    return { accepted: true, resource: body.resource };
  }

  @Post('cache/bump-namespace')
  @RequirePermissions('system:manage')
  async bumpCacheNamespace(@Req() request: AuthenticatedRequest, @Body() body: CacheNamespaceDto) {
    const scope = body.namespace === 'providerReadiness' ? 'global' : request.user.organizationId;
    await this.cacheInvalidation?.bump(body.namespace, scope);
    return { accepted: true, namespace: body.namespace };
  }
}
