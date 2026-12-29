import type { InspectionType } from '../enums/index.js';
import type { FindingRejectReason } from './ai-guidance.js';
import type { JobAreaNote, OfficeNote } from './job-notes.js';
import type { JobberDayWorkOrder, WorkOrderJobberSchedule } from './jobber-day.js';
import type { PhotoCaptureTimeSource } from './photo-capture-time.js';
import type { PlaceKind } from './place-kind.js';
import type { PropertyDetailsView, PropertyOwnerView } from './property-details.js';
import type { PropertyServiceStatus } from './property-service.js';
import type { JobberBookingStatus } from './visit-details-writer.js';
import type { VisitServicesReport } from './visit-services.js';
import type { VisitOpenWork } from './visit-state.js';

export interface Paginated<T> {
  items: T[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}

export interface AdminProfile {
  id: string;
  email: string;
  displayName: string;
  isActive: boolean;
  memberships: Array<{ role: string; organization: { id: string; name: string } }>;
  // Effective permissions for the resolved organization. Except for the
  // bootstrap SYSTEM_ADMIN principal, these come only from custom roles.
  permissions: string[];
}

export interface AdminRoleSummary {
  id: string;
  name: string;
  description: string | null;
  permissions: string[];
  assignedUserCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface AdminRole extends AdminRoleSummary {
  assignedUsers: Array<{ id: string; displayName: string; email: string }>;
}

export interface AdminUserRoleRef {
  id: string;
  name: string;
}

/**
 * Whether an account currently has the application open.
 *
 * Derived from a live websocket, so it means "listening right now" — not "on
 * shift". A technician whose phone has backgrounded the app reads as offline
 * while still working, which is why `lastSeenAt` travels with it: offline with
 * a recent time is a different fact from offline with none.
 */
export interface AccountPresence {
  isOnline: boolean;
  lastSeenAt: string | null;
}

export interface AdminUser {
  id: string;
  email: string;
  displayName: string;
  isActive: boolean;
  isSystemAdmin: boolean;
  createdAt: string;
  customRoles: AdminUserRoleRef[];
  isOnline?: boolean;
  lastSeenAt?: string | null;
}

export interface AdminUserDetail extends AdminUser {
  permissions: string[];
  /** E.164, or null when none is on file (`formatPhoneNumber` to show it). */
  phone?: string | null;
  /** The same account also signs in to the inspection app. */
  hasTechnicianAccess?: boolean;
}

/**
 * A change to a person's own details, from the user page or the technician
 * page -- the same account either way. Every field is optional; a field left
 * out is left alone. `phone: null` (or an empty string) clears the number.
 */
export interface UpdateAccountProfileInput {
  displayName?: string;
  email?: string;
  phone?: string | null;
  /** A technician's pest control license number (2026-11-16); null or empty clears it. */
  pestLicenseNumber?: string | null;
}

export interface CreatedUserAccount extends AdminUserDetail {
  mustChangePassword: true;
  temporaryPassword: string;
  emailDeliveryStatus: MailDeliveryStatus;
}

export interface AdminDashboard {
  metrics: {
    portfolios: number;
    properties: number;
    units: number;
    leases: number;
    unassigned: number;
    assigned: number;
    inProgress: number;
    completed: number;
    technicians: number;
  };
  lastSync: PropertywareSyncRun | null;
  recentErrors: Array<{
    id: string;
    entityType: string;
    errorCode: string;
    sanitizedMessage: string;
    createdAt: string;
  }>;
  providerReadiness: ProviderReadiness[];
}

export interface AdminPortfolio {
  id: string;
  externalId: string;
  name: string;
  abbreviation?: string | null;
  lastSyncedAt: string;
}

export type TotalAreaSource =
  'PROPERTYWARE_BUILDING' | 'PROPERTYWARE_UNITS_SUM' | 'MANUAL' | 'UNKNOWN';

export interface PropertyTotalArea {
  value: number | null;
  unit: string | null; // normalized, e.g. "sq ft"
  source: TotalAreaSource;
  derived: boolean; // true when summed from parts rather than a reported total
  updatedAt: string | null;
  label: string; // display-ready, e.g. "2,450 sq ft" or "Not provided"
}

export interface PropertyLeaseSummary {
  activeLeaseCount: number;
  scheduledMoveOutCount: number;
  vacantUnitCount: number;
  /** Active leases whose term ends within LEASE_EXPIRING_SOON_DAYS. */
  expiringSoonCount: number;
  /**
   * False when no units have synced for this property, so no lease conclusion
   * can be drawn. Absent data is not the same as a known absence of leases, and
   * the two must never read alike.
   */
  leaseDataAvailable: boolean;
  /**
   * Earliest upcoming lease end across the property's active leases, or null
   * when none has an end date. Derived from the lease term (`endDate`), which
   * is a different signal from a tenant's scheduled move-out.
   */
  nextLeaseEndDate?: string | null;
  summary: string; // compact, e.g. "3 active leases · 1 ending within 60 days · 2 vacant units"
}

/**
 * How close a technician has to be for this property to count as visited.
 *
 * Always present on a property detail, never null: one without a row of its
 * own is on `SEGMENT_DEFAULTS`, which is a real answer rather than an absence.
 * `set` is what separates "nobody has decided this" from "somebody chose the
 * default", and only the first should move if the default ever changes.
 */
export interface AdminPropertyGeofence {
  enterRadiusMeters: number;
  exitRadiusMeters: number;
  /** The office has put the centre somewhere other than the geocoded pin. */
  centreMoved: boolean;
  set: boolean;
}

/**
 * Where a property is, for its page.
 *
 * `AdminPropertyGeofence.centreMoved` says whether `at` is the office's own
 * position rather than the address lookup's.
 */
export interface AdminPropertyLocation {
  /**
   * Where every map, the Group maker and the planner have it. Null when it is
   * nowhere: then it is in no group, and no build can give its visit a day.
   */
  at: { latitude: number; longitude: number } | null;
  /** Where the address lookup put it, which is what it goes back to without the office's own; null when the address was not found. */
  fromAddress: { latitude: number; longitude: number } | null;
  /** `at` is only the middle of its ZIP code: the street was not found. */
  approximate: boolean;
}

/**
 * The `sourceSystem` of a property the console created to demonstrate the app,
 * rather than one the Propertyware sync brought in.
 *
 * Shared because both ends need the same word: the backend writes it as the
 * isolation boundary the sync is scoped away from, and the console reads it to
 * label the row. A demo property that looked like a real one on the properties
 * page would be the whole risk of having this feature at all.
 */
export const DEMO_PROPERTY_SOURCE_SYSTEM = 'demo';

/** Whether this property is a demo fixture rather than a managed home. */
export const isDemoProperty = (property: { sourceSystem?: string | null }) =>
  property.sourceSystem === DEMO_PROPERTY_SOURCE_SYSTEM;

/** What deleting a demo property removed. */
export interface DeletedDemoProperty {
  deleted: true;
  id: string;
  name: string;
  /**
   * How many inspections went with it.
   *
   * Reported because it is the part the reader cannot see afterwards, and the
   * part that destroyed recordings. Zero is the ordinary case.
   */
  inspectionsErased: number;
  /**
   * Media the database forgot but storage still holds.
   *
   * Storage is cleared after the commit, so a Cloudflare or R2 failure leaves an
   * object with nothing pointing at it. Surfaced rather than swallowed: the
   * delete did succeed, and this is the footnote.
   */
  orphanedStorageObjects: number;
}

export interface AdminProperty {
  id: string;
  externalId: string;
  name: string;
  geofence?: AdminPropertyGeofence;
  /** On the property's own page only, not in lists. */
  location?: AdminPropertyLocation;
  addressLine1?: string | null;
  addressLine2?: string | null;
  city?: string | null;
  state?: string | null;
  postalCode?: string | null;
  sourceStatus?: string | null;
  /**
   * Which system this property came from — `propertyware` for the portfolio,
   * `demo` for one the console created to demonstrate the app.
   *
   * Present so a demo property can be labelled as one. It is not a name or a
   * flag somebody can edit into agreement: it is the same column the sync is
   * scoped to, so a row that says `demo` is a row no sync will ever touch.
   */
  sourceSystem?: string | null;
  /** The client made in this app that an address made here is one of; null while it has none. */
  appClientId?: string | null;
  /** What an address made here is: a store, an office, something else. Null for every home. */
  placeKind?: PlaceKind | null;
  isActive: boolean;
  lastSyncedAt: string;
  /**
   * Null for a property Propertyware holds without a portfolio assignment.
   * Such a property is still fully inspectable; only the ownership grouping is
   * missing, so callers show it as unassigned rather than treating it as
   * malformed.
   */
  portfolio: { id: string; name: string; externalId: string } | null;
  totalArea?: PropertyTotalArea;
  leaseSummary?: PropertyLeaseSummary;
  _count?: { units: number; inspections: number };
  units?: AdminUnit[];
  leases?: AdminLease[];
  inspections?: AdminInspection[];
  /**
   * Everything else Propertyware holds on the property, without its access
   * codes (`/private-details`). Null until the sync has stored a snapshot;
   * absent from an older API.
   */
  details?: PropertyDetailsView | null;
  /** Its owners, from the property-owner report, without their phones. */
  owner?: PropertyOwnerView | null;
  /**
   * What the office has said ahead of Propertyware: the owner ended the
   * management, or the property left the benefit package. Absent from an older API.
   */
  serviceStatus?: PropertyServiceStatus;
}

export interface AdminFloorPlan {
  id: string;
  propertyId: string;
  /** Null = building-level plan shared by all units; set = one unit's plan. */
  unitId?: string | null;
  unit?: { id: string; name: string } | null;
  fileName: string;
  mimeType: 'application/pdf' | 'image/jpeg' | 'image/png';
  sizeBytes: number;
  status: 'UPLOADED' | 'PROCESSING' | 'REVIEW_REQUIRED' | 'APPROVED' | 'FAILED';
  createdAt: string;
  updatedAt: string;
  extractionJobs?: AdminFloorPlanExtractionJob[];
}

export interface AdminFloorPlanExtractionJob {
  id: string;
  floorPlanId: string;
  status: 'PENDING' | 'RUNNING' | 'COMPLETED' | 'FAILED';
  provider: string;
  modelId: string;
  schemaVersion: string;
  errorCode?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AdminFloorPlanExtractionSummary {
  detectedCount: number;
  createdCount: number;
  alreadyPresentCount: number;
  /** Areas whose spatial marker was missing or invalid (needs manual placement). */
  markerWarnings?: number;
}

export interface AdminFloorPlanExtractionResult {
  id: string;
  status: 'COMPLETED';
  provider: string;
  modelId: string;
  summary: AdminFloorPlanExtractionSummary;
  areas: AdminPropertyArea[];
}

/** Extraction runs outside the request; the client polls this until it settles. */
export interface AdminFloorPlanExtractionStarted {
  jobId: string;
  status: 'RUNNING';
}

export interface AdminFloorPlanExtractionJob {
  id: string;
  status: 'PENDING' | 'RUNNING' | 'COMPLETED' | 'FAILED';
  errorCode?: string | null;
  summary?: AdminFloorPlanExtractionSummary | null;
}

export type AreaEnvironment = 'INDOOR' | 'OUTDOOR' | 'SEMI_OUTDOOR';

export type MarkerSource =
  | 'AI_EXTRACTED'
  | 'DETERMINISTIC_EXTRACTED'
  | 'ADMIN_ADJUSTED'
  | 'ADMIN_PLACED'
  | 'UNKNOWN';

/** Spatial marker for an area — normalized 0..1 fractions of the source image/page. */
export interface AdminAreaMarker {
  available: true;
  x: number;
  y: number;
  source?: MarkerSource | string | null;
  confidence?: number | null;
  updatedAt?: string | null;
}

export interface AdminAreaBoundingBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface AdminPropertyArea {
  id: string;
  propertyId: string;
  /** Server revision used to reject stale reads and conflicting edits. */
  updatedAt: string;
  /** Null = building-level area shared by all units; set = one unit's area. */
  unitId?: string | null;
  unit?: { id: string; name: string } | null;
  name: string;
  inspectionOrder: number;
  isRequired: boolean;
  /**
   * Whether this area holds an air conditioner.
   *
   * Scheduling scope, not a condition observation: an HVAC inspection covers
   * every area where this is true. Optional on the contract because a client
   * built against an older server will not receive it, and `false` is the right
   * reading of its absence.
   */
  status: 'DRAFT' | 'APPROVED' | 'REJECTED';
  source: string;
  environment?: AreaEnvironment;
  category?: string | null;
  notes?: string | null;
  archivedAt?: string | null;
  createdBy?: { id: string; displayName: string } | null;
  floor?: { id: string; name: string; sortOrder: number } | null;
  /**
   * `checklistItems` excludes archived ones. Zero means a technician sees a
   * generated fallback list for this area rather than one an administrator
   * wrote, which is worth knowing before scheduling work against it.
   */
  _count?: { inspectionAreas: number; checklistItems?: number };
  /** The plan version these marker coordinates belong to (null = legacy/manual). */
  sourceFloorPlanId?: string | null;
  sourcePageNumber?: number | null;
  /** Null when the area has no marker for the current plan version. */
  marker?: AdminAreaMarker | null;
  boundingBox?: AdminAreaBoundingBox | null;
}

export interface AdminDeleteResult {
  id: string;
  deleted: true;
  deletedAt: string;
}

export interface AdminBulkDeleteResult {
  ids: string[];
  deleted: number;
  deletedAt: string;
}

/**
 * One reason an account cannot be deleted, with the count that makes it
 * concrete. "Cannot delete this technician" is not actionable; "42 video
 * captures, 8 approved findings" tells an administrator what they would be
 * erasing and why deactivating is the right action instead.
 */
export interface AccountDeletionBlocker {
  kind:
    | 'MEDIA_CAPTURED'
    | 'PHOTOS_CAPTURED'
    | 'FINDINGS_REVIEWED'
    | 'INSPECTIONS_FINALIZED'
    | 'REPORTS_SHARED'
    | 'WORK_ASSIGNED_TO_OTHERS';
  count: number;
  label: string;
}

/**
 * What deleting an account would destroy and what it would release, resolved
 * before anything is destroyed so the confirmation can state consequences
 * rather than ask for a leap of faith.
 */
export interface AccountDeletionPreflight {
  id: string;
  displayName: string;
  email: string;
  /** False when any blocker is present. Deactivation is always available. */
  canDelete: boolean;
  /** Evidence that must stay attributed. Non-empty means deletion is refused. */
  blockers: AccountDeletionBlocker[];
  /**
   * Given up on delete. Assignments are scheduling, not evidence: releasing
   * them returns each inspection to the unassigned pool for reassignment.
   */
  releases: {
    ongoingInspections: number;
    totalAssignments: number;
    roleAssignments: number;
    mobileDevices: number;
  };
}

export interface AccountDeletionResult extends AdminDeleteResult {
  /** Inspections handed back to the pool, so the caller can say how many. */
  releasedInspections: number;
  /**
   * False when the profile was removed but the sign-in identity outlived it —
   * the address stays claimed upstream and cannot be re-provisioned until an
   * administrator clears it.
   */
  identityRemoved: boolean;
}

export interface AdminUnit {
  id: string;
  externalId: string;
  name: string;
  isActive: boolean;
  bedrooms?: number | null;
  bathrooms?: number | null;
  lastSyncedAt: string;
  // Relevant (active) lease status for this unit, or null when none applies.
  leaseStatus?: string | null;
  scheduledMoveOutDate?: string | null;
  /** End of the lease term. Distinct from a scheduled move-out. */
  leaseEndDate?: string | null;
}

export interface AdminLease {
  id: string;
  externalId: string;
  leaseName?: string | null;
  sourceStatus?: string | null;
  startDate?: string | null;
  endDate?: string | null;
  scheduledMoveOutDate?: string | null;
  /**
   * Last time a sync saw this lease in the Propertyware feed.
   *
   * Leases are never deactivated for being absent — the published report is a
   * view, not a full inventory — so a stale value here is the only sign that a
   * lease has stopped being confirmed.
   */
  lastSeenAt?: string | null;
}

export interface AdminAssignment {
  id: string;
  inspectionId: string;
  technicianId: string;
  assignedById: string;
  status: string;
  isCurrent: boolean;
  assignedAt: string;
  endedAt?: string | null;
  reason?: string | null;
  technician?: { id: string; displayName: string; email: string; isActive?: boolean };
  assignedBy?: { id: string; displayName: string };
  endedBy?: { id: string; displayName: string } | null;
  inspection?: AdminInspection & {
    propertywareBuilding?: Pick<
      AdminProperty,
      'id' | 'name' | 'addressLine1' | 'city' | 'state'
    > | null;
    propertywareUnit?: Pick<AdminUnit, 'id' | 'name'> | null;
  };
}

export interface AdminAssignmentListItem {
  id: string;
  inspectionId: string;
  recordType: 'ASSIGNMENT' | 'UNASSIGNED_INSPECTION';
  technicianId?: string | null;
  assignedById?: string | null;
  status: string;
  isCurrent: boolean;
  assignedAt?: string | null;
  endedAt?: string | null;
  reason?: string | null;
  technician?: { id: string; displayName: string; email: string; isActive?: boolean } | null;
  assignedBy?: { id: string; displayName: string } | null;
  inspection?: AdminInspection & {
    propertywareBuilding?: Pick<
      AdminProperty,
      'id' | 'name' | 'addressLine1' | 'city' | 'state'
    > | null;
    propertywareUnit?: Pick<AdminUnit, 'id' | 'name'> | null;
  };
}

export type AdminInspectionStatus =
  | 'SCHEDULED'
  | 'IN_PROGRESS'
  | 'TECHNICIAN_SUBMITTED'
  | 'PROCESSING'
  | 'REVIEW_REQUIRED'
  | 'UNDER_REVIEW'
  | 'TBD'
  | 'FOLLOW_UP_REQUIRED'
  | 'COMPLETED'
  | 'CANCELLED';

/** Another inspection the same Jobber visit booked; see `AdminInspection.jobberCompanionOf`. */
export interface BookedWithInspection {
  id: string;
  inspectionType: string;
  status: string;
}

/** See `AdminInspection.reportedDone`. */
export interface WorkOrderReportedDone {
  /** The sentence, word for word as it stands in the note or the summary. */
  quote: string;
  /** Where it is: one of the work order's notes, the summary of its messages, or a note on its Jobber job. */
  source: 'NOTE' | 'MESSAGES' | 'JOBBER';
  /** The note's date, or when the summary was written; ISO. */
  saidOn: string | null;
}

export interface AdminInspection {
  /**
   * Jobber's "Schedule later" was ticked on it (2026-12-22): it is off the calendar and waits in Unscheduled,
   * with whoever is on it. Said only by the list the Schedule's Unscheduled panel reads.
   */
  scheduledLater?: boolean;
  id: string;
  status: AdminInspectionStatus;
  inspectionType: InspectionType;
  /** The maintenance app's work order number, on a visit it handed over (source WORK_ORDER). */
  workOrderNumber?: number | null;
  /** The job it was booked in (2026-11-20): its number links to the job page. Null before jobs. */
  job?: { id: string; number: string; title: string } | null;
  baselineInspectionId?: string | null;
  baselineInspection?: {
    id: string;
    inspectionType: InspectionType;
    scheduledAt: string;
    completedAt?: string | null;
  } | null;
  priority: string;
  scheduledAt: string;
  startedAt?: string | null;
  submittedAt?: string | null;
  /**
   * Submitted with room videos still on their way from the phone (2026-11-14):
   * review waits for them until this moment. Null when nothing is awaited.
   */
  lateVideosUntil?: string | null;
  /**
   * The inspection itself, apart from the job's other tasks: its first
   * photograph or recording to its last, on the phone's own clock where the
   * phone gave one. Null before there are two moments to measure between.
   */
  inspectionWorked?: { from: string; to: string; clock: 'DEVICE' | 'SERVER' } | null;
  completedAt?: string | null;
  finalizedAt?: string | null;
  finalizedBy?: { id: string; displayName: string } | null;
  completionBlockedReason?: string | null;
  /** What a submitted visit still owes; with anything in it the visit is Partially complete. */
  openWork?: VisitOpenWork | null;
  tbdReason?: string | null;
  followUpRequired?: boolean;
  followUpDueAt?: string | null;
  followUpTasks?: string | null;
  parentInspectionId?: string | null;
  inspectionRound?: number;
  createdAt: string;
  updatedAt: string;
  internalNotes?: string | null;
  /**
   * The Jobber visit's title and Details, as the sync last read them.
   *
   * On the detail only. They carry the tenant's phone number and access codes,
   * so they are never part of a shared report. Read with `parseVisitDetails`.
   */
  jobberVisitTitle?: string | null;
  jobberVisitDetails?: string | null;
  /**
   * The office's own title and date for the report (2026-12-15), in place of
   * the form's name and the day it was completed; null where it set none. The
   * visit, Jobber and the timesheet keep theirs. `reportDate` is a day, "2026-12-15".
   */
  reportTitle?: string | null;
  reportDate?: string | null;
  /** Jobber's number for the visit's job, "20625" (2026-11-06); null for one Jobber has not numbered or the sync has not seen. */
  jobberJobNumber?: string | null;
  /** Jobber's id for that job: with it the number opens the job's page here, and the detail's side panel reads its notes and time. */
  jobberJobId?: string | null;
  /**
   * A work order whose notes or messages say the work was done, as the AI
   * read them (2026-12-10), with the sentence it relied on. Null when nothing
   * says so, or somebody said "Not done". On the lists.
   */
  reportedDone?: WorkOrderReportedDone | null;
  /**
   * The property's Jobber client (2026-12-08), for the link to that client's page.
   * On the Unassigned list only; null where no link names one client.
   */
  jobberClientId?: string | null;
  /** What the technician reported at submission about the services the visit booked. */
  servicesReport?: VisitServicesReport | null;
  servicesReportedAt?: string | null;
  /**
   * The visit this console asked Jobber to book when the inspection was created.
   *
   * Null for anything booked in Jobber by the office, or created without one.
   */
  jobberBooking?: JobberBookingStatus | null;
  /** Console edits to the Jobber visit still waiting for Jobber, or refused by it. */
  jobberPushes?: {
    /** JOB_TITLE_EDIT: the job's title after a move-in was made a move-out, or back (2026-12-17). */
    kind: 'VISIT_RESCHEDULE' | 'VISIT_ASSIGN' | 'VISIT_EDIT' | 'VISIT_CANCEL' | 'JOB_TITLE_EDIT';
    status: 'PENDING' | 'FAILED' | 'ABANDONED';
    attempts: number;
    lastError: string | null;
  }[];
  /** Whether changes made in the console to a Jobber visit are sent to Jobber. */
  jobberEditsPushed?: boolean;
  /**
   * The other job the same Jobber visit booked (2026-10-13: an HVAC and an
   * occupied inspection on one visit). `jobberCompanionOf` on the second job
   * names the first, which holds the visit; `jobberCompanions` on the first
   * names the second. Its day, technician and Details follow the visit.
   */
  jobberCompanionOf?: BookedWithInspection | null;
  jobberCompanions?: BookedWithInspection[];
  /**
   * The report's closing block, written at sign-off. Distinct from
   * `internalNotes`, which is never published — these three are printed on the
   * document a tenant and an owner read.
   */
  nextInspectionAlert?: string | null;
  maintenanceComments?: string | null;
  generalComments?: string | null;
  propertySnapshot?: unknown;
  leaseSnapshot?: unknown;
  propertywareBuilding?: Pick<
    AdminProperty,
    'id' | 'name' | 'addressLine1' | 'city' | 'state'
  > | null;
  propertywareUnit?: Pick<AdminUnit, 'id' | 'name'> | null;
  propertywareLease?: Pick<AdminLease, 'id' | 'leaseName' | 'scheduledMoveOutDate'> | null;
  assignments: AdminAssignment[];
  /**
   * What has actually been recorded against this inspection.
   *
   * Present on the list, so a queue can show at a glance which records still
   * need their evidence. `photos` is the load-bearing one: an inspection is
   * created with its property's approved layout snapshotted onto it, so an area
   * count says a plan existed rather than that anybody walked the property.
   */
  evidence?: {
    areas: number;
    findings: number;
    photos: number;
    /** Present on the detail only. Recordings and checklist responses are
     * evidence too, and the import warns from all of them: it replaces what it
     * finds, so the console has to say what is standing there first. */
    media?: number;
    responses?: number;
  };
  /**
   * Benefit-package enrolment for the tenancy at this property.
   *
   * Null when there is no active tenancy — vacant, or a property the tenancy
   * report does not cover. Deliberately not "not enrolled": there is nobody to
   * enrol. `NOT_VERIFIED` is the office's own third answer, meaning nobody has
   * checked. `MIXED` is a multi-unit building whose tenancies disagree.
   */
  tbp?: 'ENROLLED' | 'NOT_ENROLLED' | 'NOT_VERIFIED' | 'MIXED' | null;
  /**
   * Whether this job is a benefit-package visit (2026-11-06): on a quarter's plan,
   * or booked as one in Jobber. The visit decides; `tbp` above is the tenant's
   * enrolment today, which can differ. On the one inspection only.
   */
  tbpVisit?: boolean;
  /**
   * Whether somebody lives there today, by the rule the property page uses for
   * a vacant unit: an active lease, or an active tenancy on a whole-property
   * job. Today, not on the day of the visit. Null with no property to ask about.
   * On the one inspection only.
   */
  occupancy?: 'OCCUPIED' | 'VACANT' | null;
  /** The visit's zone: as its title names it, else the tenancy's. On the one inspection only. */
  zone?: string | null;
  /** The rooms the technician wrote something on, in walk order. On the one inspection only. */
  areaNotes?: JobAreaNote[];
  /** What the office wrote on the job, newest first. On the one inspection only. */
  officeNotes?: OfficeNote[];
  /**
   * A move-out with no move-in to compare against.
   *
   * Only ever present on a MOVE_OUT — on any other type the question is
   * meaningless, and a `false` would read as an assurance that something had
   * been checked. Computed with the comparison's own baseline predicate, so it
   * cannot claim a baseline that `generate` would then refuse.
   */
  baselineMissing?: boolean;
  /**
   * A maintenance work order's approval and estimate, for the Work orders
   * list's Approval column (2026-11-26). Only on that list (`source=WORK_ORDER`);
   * null anywhere else.
   */
  workOrder?: JobberDayWorkOrder | null;
  /**
   * Whether the work order's Jobber job has a visit booked (2026-11-26: "a
   * checker whether the app is already scheduled in jobber"). From the visits
   * the sync stored -- 7 days back to 60 ahead -- never a call to Jobber. Only
   * on the Work orders list; null there when the work order has no Jobber job.
   */
  jobberSchedule?: WorkOrderJobberSchedule | null;
  /**
   * The move-in a move-out is compared against: the latest that qualifies, as
   * the comparison and the AI analysis both choose it. Not `baselineInspection`,
   * which is only the link written when the move-out was created. Null when
   * there is none; absent on every other type.
   */
  comparisonBaseline?: { id: string; scheduledAt: string } | null;
  /**
   * The quarter of the benefit-package programme this visit belongs to.
   *
   * Not the quarter its day falls in. A plan may start fifteen days before
   * its quarter, so Q4's first visits are scheduled in September; the plan
   * that made them is what decides, then the Jobber title, then the day.
   */
  quarter?: string;
  /**
   * A Jobber visit, whose date only Jobber changes.
   *
   * Present on the detail. The API refuses a new date for one, because the
   * sync puts Jobber's date back on its next pass; the edit form says where
   * the change has to be made instead of accepting one that will not last.
   */
  scheduledInJobber?: boolean;
  audit?: Array<{ id: string; action: string; metadata?: unknown; createdAt: string }>;
}

export type ComparisonClassification =
  | 'UNCHANGED'
  | 'IMPROVED'
  | 'NEW_DAMAGE'
  | 'WORSENED'
  | 'RESOLVED'
  | 'MISSING_BASELINE'
  | 'MISSING_MOVE_OUT_EVIDENCE'
  | 'NOT_COMPARABLE'
  | 'REQUIRES_REVIEW';

export type ComparisonStatus = 'DRAFT' | 'UNDER_REVIEW' | 'APPROVED' | 'REJECTED';

export type ComparisonMatchMethod =
  | 'LOCAL_AREA_ID'
  | 'APPROVED_ALIAS'
  | 'NORMALIZED_NAME'
  | 'AREA_CATEGORY'
  | 'CONFIGURED_MAPPING'
  | 'AI_SUGGESTED'
  | 'MANUAL'
  | 'UNMATCHED';

export interface AdminAreaComparison {
  id: string;
  areaName: string;
  floorName?: string | null;
  classification: ComparisonClassification;
  matchMethod: ComparisonMatchMethod;
  matchConfidence: number;
  summary?: string | null;
  /** The move-out's own area, to open its evidence from the comparison. */
  moveOutAreaId?: string | null;
  /** The move-in room it was compared with, by the move-in's name; null when there is none. */
  moveInAreaName?: string | null;
  /** Each checklist item, move-in against move-out. Empty for a comparison generated before items. */
  items?: AdminComparisonItem[];
  /** Move-out findings about none of the items. */
  otherFindings?: AdminComparisonFinding[];
  /**
   * New or worse damage the office confirmed from the move-out recording, by
   * finding title -- what the report counts beside the new items.
   */
  fromRecording?: string[];
  /**
   * AI findings of new damage here still waiting to be confirmed from the
   * recording. Console only, never printed: they are not on the report yet.
   */
  aiNote?: string | null;
}

/** One checklist item's grades at one inspection. Null is "not graded". */
export interface AdminComparisonItemSide {
  clean: boolean | null;
  undamaged: boolean | null;
  working: boolean | null;
  comment: string | null;
}

export type ComparisonItemChange =
  | 'NEW_DAMAGE'
  | 'ALREADY_DAMAGED'
  | 'REPAIRED'
  | 'NO_CHANGE'
  | 'NO_BASELINE'
  | 'NOT_GRADED';

export interface AdminComparisonFinding {
  id: string;
  title: string;
  severity: string;
  findingType: string;
  reviewStatus: string;
  source: string;
}

/** One checklist item, move-in against move-out. */
export interface AdminComparisonItem {
  itemId: string;
  label: string;
  moveIn: AdminComparisonItemSide | null;
  moveOut: AdminComparisonItemSide | null;
  change: ComparisonItemChange;
  /** Dirty at move-out: a cleaning matter, kept apart from damage. */
  cleaning: 'NEEDS_CLEANING' | 'ALREADY_DIRTY' | null;
  /** The move-out's findings about this item, read when the comparison is. */
  findings: AdminComparisonFinding[];
}

/**
 * Move-in vs move-out comparison for a move-out inspection (spec §12).
 *
 * Nobody approves it (the office, 2026-10-07): it is drawn from the
 * technician's checklists and the findings the office confirmed, kept current
 * by the server, and can be sent as soon as it exists.
 */
export interface AdminInspectionComparison {
  id: string;
  moveOutInspectionId: string;
  moveInInspectionId: string;
  overallCondition: ComparisonClassification;
  version: number;
  generator: string;
  summary?: string | null;
  generatedAt: string;
  /** Move-out recordings still being processed: their findings are yet to come. */
  recordingsProcessing: number;
  /** Move-out findings waiting to be confirmed; not on the report until they are. */
  findingsToConfirm: number;
  areas: AdminAreaComparison[];
}

export type ChargeStatus =
  | 'DRAFT'
  | 'PENDING_REVIEW'
  | 'APPROVED'
  | 'REJECTED'
  | 'ADJUSTED'
  | 'WAIVED';
export type ChargeSource = 'AI_SUGGESTED' | 'TECHNICIAN' | 'SYSTEM' | 'ADMINISTRATOR';
export type PetReviewStatus = 'PENDING_REVIEW' | 'UNIQUE_PET' | 'DUPLICATE' | 'INSUFFICIENT_EVIDENCE';
export type PetAuthorizationStatus = 'UNKNOWN' | 'AUTHORIZED' | 'UNAUTHORIZED';

export interface AdminChargeRule {
  id: string;
  code: string;
  description?: string | null;
  amount: number;
  currency: string;
  calculationType: string;
  isActive: boolean;
  effectiveFrom: string;
  effectiveTo?: string | null;
}

export interface AdminCharge {
  id: string;
  inspectionId: string;
  chargeCode: string;
  description: string;
  propertyAreaId?: string | null;
  findingId?: string | null;
  petCandidateId?: string | null;
  quantity: number;
  unitAmount: number;
  proposedAmount: number;
  approvedAmount?: number | null;
  currency: string;
  status: ChargeStatus;
  source: ChargeSource;
  reason?: string | null;
  reviewedAt?: string | null;
  createdAt: string;
}

export interface AdminPetCandidate {
  id: string;
  species: string;
  label: string;
  description?: string | null;
  reviewStatus: PetReviewStatus;
  authorizationStatus: PetAuthorizationStatus;
  observationCount: number;
  reviewedAt?: string | null;
  reviewNote?: string | null;
}

export interface AdminPetObservation {
  id: string;
  petCandidateId?: string | null;
  temporaryLabel: string;
  species: string;
  description?: string | null;
  characteristics?: string | null;
  notes?: string | null;
  propertyAreaId?: string | null;
  photoIds: string[];
  mediaIds: string[];
  possibleDuplicateOfId?: string | null;
}

export interface AdminInspectionPets {
  candidates: AdminPetCandidate[];
  observations: AdminPetObservation[];
}

/** Charge comparison report (spec §14) — export-ready structured data. */
export interface AdminChargeReport {
  property: {
    name: string;
    address?: string | null;
    cityState?: string | null;
    unit?: string | null;
    lease?: string | null;
    scheduledMoveOut?: string | null;
  };
  inspection: { id: string; status: string; type: InspectionType; scheduledAt: string };
  comparison: {
    status: ComparisonStatus;
    overallCondition: ComparisonClassification;
    areas: Array<{ areaName: string; classification: ComparisonClassification; requiresReview: boolean }>;
  } | null;
  newOrWorsenedFindings: Array<{
    id: string;
    area: string;
    title: string;
    severity: string;
    reviewStatus: string;
  }>;
  existingConditionExclusions: Array<{ id: string; area: string; title: string }>;
  petReview: Array<{
    id: string;
    label: string;
    species: string;
    reviewStatus: PetReviewStatus;
    authorizationStatus: PetAuthorizationStatus;
    observationCount: number;
  }>;
  charges: { proposed: AdminCharge[]; approved: AdminCharge[]; rejected: AdminCharge[] };
  rule: AdminChargeRule | null;
  totals: { currency: string; proposedTotal: number; approvedTotal: number };
}

/** An inspection area shown in the workflow (used by the merge UI). */
export interface AdminInspectionArea {
  id: string;
  propertyAreaId: string;
  name: string;
  floorName?: string | null;
  environment: 'INDOOR' | 'OUTDOOR' | 'SEMI_OUTDOOR';
  completionStatus: string;
  mediaCount: number;
  photoCount: number;
}

/** Result of merging two inspection areas. */
export interface MergeInspectionAreasResult {
  movedMedia: number;
  movedPhotos: number;
  movedFindings: number;
  demotedPrimaries: number;
  areas: AdminInspectionArea[];
}

export interface AdminAuditEvent {
  id: string;
  action: string;
  createdAt: string;
  /** Who did it: a person's name, "API client" for a key, null when unknown. */
  actorName?: string | null;
  /**
   * What it was done to, when that can be said safely: the area for an area's
   * review mark, the finding's title for a decision. Never a reason or a note.
   */
  detail?: string | null;
}

/**
 * Which document a share link serves: the inspection's own report, or -- for a
 * move-out -- its comparison with the move-in.
 */
export type ReportShareKind = 'INSPECTION' | 'COMPARISON';

export interface AdminReportShare {
  id: string;
  inspectionId: string;
  token: string;
  /** Which document this link serves; `sharePath` follows from it. */
  kind: ReportShareKind;
  sharePath: string;
  recipientEmail?: string | null;
  expiresAt: string;
  revokedAt?: string | null;
  createdAt: string;
  /** Present on creation when the backend attempted SMTP delivery. */
  emailDeliveryStatus?: MailDeliveryStatus;
}

/** Letterhead block. Deployment-level branding, not per-organization. */
export interface PublicReportBrand {
  name: string;
  addressLine1?: string | null;
  addressLine2?: string | null;
  phone?: string | null;
  email?: string | null;
}

/**
 * A homeowner-visible photo. Only area overviews and photos attached to an
 * APPROVED finding are ever included, so nothing here reveals pending or
 * rejected AI output. `contentPath` is capability-scoped by the share token.
 */
export interface PublicReportPhoto {
  id: string;
  roomId: string;
  /** Caption. The checklist item's name when the photo evidences one. */
  label?: string | null;
  /**
   * The checklist item this photograph evidences, if any.
   *
   * Carried separately from `label` so a renderer can group photographs under
   * their table row rather than only captioning them — which is how the
   * office's printed report is laid out.
   */
  checklistItem?: string | null;
  notes?: string | null;
  capturedAt: string;
  /**
   * What `capturedAt` rests on. The stamp is only printed when this is known;
   * absent on a report from a backend that predates it.
   */
  captureTimeSource?: PhotoCaptureTimeSource | null;
  width?: number | null;
  height?: number | null;
  contentPath: string;
}

/** One checklist row as the printed report shows it. */
export interface PublicReportChecklistItem {
  id: string;
  label: string;
  /**
   * The words that identify this item — "wall", "ceiling".
   *
   * Carried so the report can find the finding that explains a failed axis.
   * Optional: a report generated against a backend that predates this still
   * renders, it just falls back to matching on the label alone.
   */
  keywords?: string[];
  isClean: boolean | null;
  isUndamaged: boolean | null;
  isWorking: boolean | null;
  comment?: string | null;
  /**
   * How the item is answered, and the answer, when it is not a three-axis
   * verdict.
   *
   * An occupied inspection asks two questions per room -- "Room condition",
   * "Overall condition" -- and stores the chosen option here with all three
   * axes null. Without it the report printed both rows empty. Sent only for
   * occupied items; absent means a STATUS row, which is every report from
   * before this.
   */
  responseType?: 'STATUS' | 'READING' | 'TEXT' | 'CHOICE';
  textValue?: string | null;
}

export interface PublicInspectionReport {
  /**
   * A move-in's second report (the office, 2026-12-12). A move-in has two:
   * Good -- the report it has always had, the house as the tenant receives it,
   * which an owner is sent -- and Needs review, for the office: only the rooms
   * where the walkthrough said something is not in good order, their rows
   * scored N or commented on, what the inspector said each needs, and the
   * photographs filed under what was found.
   *
   * Absent on every other report, the Good one included.
   */
  variant?: 'NEEDS_REVIEW';
  /** With `variant`: how many rooms the inspection covers, of which `rooms` are the ones to review. */
  roomsWalked?: number;
  brand: PublicReportBrand;
  property: {
    name: string;
    addressLine1: string;
    unitName?: string | null;
    city: string;
    state: string;
    postalCode: string;
  };
  inspection: {
    type: string;
    status: string;
    scheduledAt: string;
    completedAt?: string | null;
    /**
     * Who carried out the inspection, for the report's "Inspector" line.
     *
     * Every current assignee, joined — the office's reports name more than one
     * person on a job. Null when nobody is assigned; the report should not
     * claim an inspector it does not have.
     */
    inspector?: string | null;
    /**
     * The name of the form the inspector worked from — "Exit Inspection" — as
     * distinct from the enum. Deployment-overridable, because this is the
     * organisation's vocabulary. The office's own title for the report when
     * it set one (2026-12-15).
     */
    templateLabel?: string | null;
    /**
     * The office's date for the report, "2026-12-15" (2026-12-15), printed in
     * place of the day it was completed. Null where it set none.
     */
    reportDate?: string | null;
  };
  rooms: Array<{
    id: string;
    name: string;
    floorName?: string | null;
    completionStatus: string;
    skipReason?: string | null;
    completedAt?: string | null;
    /**
     * The condition checklist as the technician scored it, in the order the
     * printed report prints it.
     *
     * Every axis is a **tri-state**: true, false, or null for "not assessed".
     * The report renders null as an empty cell, exactly as the office's
     * existing reports do — printing "No" for an unassessed row would publish
     * a defect nobody observed.
     */
    checklist: PublicReportChecklistItem[];
    /**
     * What the room needs, from the summary of its recordings, grouped as the
     * office groups it -- "Repairs / Maintenance", "Painting", "Cleaning". Each
     * action names the checklist item it belongs to, and the report prints it
     * in that item's Comments cell (the maintenance team, 2026-10-08); one that
     * belongs to no item goes on an "Other" row.
     *
     * **Absent** while the room has no current summary -- not summarized yet,
     * a recording added since, or written before actions named their item --
     * and the Comments then come from the findings as before. Present and
     * empty: summarized, and nothing is needed. The recordings' transcript is
     * never part of the report; the console shows it.
     */
    actions?: Array<{
      heading: string;
      items: Array<{
        text: string;
        details: string[];
        itemId?: string | null;
        /**
         * When a person marked it repaired after the walkthrough: printed as
         * repaired on that date, never as still needed. Absent otherwise.
         */
        repairedAt?: string | null;
      }>;
    }>;
    /**
     * What the inspector said is in good order -- clean, undamaged, working,
     * installed -- from the same summary, each beside the checklist item it is
     * about (the office, 2026-11-19: a move-in report must show the house's
     * actual condition, not only what needs doing). One about no item goes on
     * the "Other" row.
     *
     * A move-in only, and only from a current summary that has them. Absent
     * otherwise, and the report prints as it did.
     */
    observations?: Array<{ text: string; itemId?: string | null }>;
  }>;
  findings: Array<{
    id: string;
    /** InspectionArea id, so findings group under their room. Null if the room was removed. */
    roomId?: string | null;
    roomName: string;
    title: string;
    description: string;
    category: string;
    severity: string;
    comparisonResult: string;
    baselineCondition: string;
  }>;
  /**
   * What the walkthrough found, for the comment beside a failed checklist row:
   * every finding the office has not rejected, confirmed or not, by its title
   * -- never its description, and never in the findings section, which stays
   * the office's confirmed findings (the office, 2026-10-07). Absent from a
   * report built by an older backend; the comments then come from `findings`.
   */
  checklistNotes?: Array<{
    /** InspectionArea id, as on a finding. Null if the room was removed. */
    roomId?: string | null;
    roomName: string;
    category: string;
    title: string;
  }>;
  photos: PublicReportPhoto[];
  /**
   * The report's closing block, written by the reviewer at sign-off.
   *
   * Three fields rather than one note because they are read by different
   * people: the alert schedules the next visit, the maintenance comments become
   * work orders, and the general comments are what the tenant reads.
   */
  closing?: {
    nextInspectionAlert?: string | null;
    maintenanceComments?: string | null;
    generalComments?: string | null;
  };
  generatedAt: string;
}

/**
 * One inspection as it appears on one side of a comparison report.
 *
 * The header line the office reads: when the visit happened and who carried it
 * out. `inspector` joins every current assignee, for the same reason the
 * inspection report does -- a job can carry more than one technician, and a
 * superseded assignment names whoever *used* to hold it.
 */
export interface ComparisonReportSide {
  inspectionId: string;
  type: string;
  status: string;
  scheduledAt: string;
  completedAt?: string | null;
  /** The office's date for this side's report, "2026-12-15"; printed in place of `completedAt`. */
  reportDate?: string | null;
  inspector?: string | null;
  templateLabel?: string | null;
}

/** One area's evidence on one side of the pairing. Null when that side has no such area. */
export interface ComparisonReportAreaSide {
  roomId: string;
  name: string;
  floorName?: string | null;
  completionStatus: string;
  skipReason?: string | null;
  checklist: PublicReportChecklistItem[];
  findings: Array<{
    id: string;
    title: string;
    description: string;
    category: string;
    severity: string;
  }>;
  photos: PublicReportPhoto[];
}

/**
 * One row of the comparison: the same area on both sides, with the verdict.
 *
 * The pairing is **not** recomputed here. `InspectionAreaComparison` already
 * records which move-in area a move-out area was matched to and the verdict
 * drawn on it -- so the report prints the console's verdict rather than a
 * second opinion that could disagree with it.
 *
 * Either side may be null: an area documented at move-in and never revisited,
 * or one that only exists at move-out. Those rows are the point of the
 * document, so they are never dropped.
 */
export interface ComparisonReportArea {
  id: string;
  areaName: string;
  floorName?: string | null;
  classification: string;
  matchMethod: string;
  matchConfidence: number;
  summary: string;
  /**
   * The checklist, item by item, as the verdict was drawn from it when the
   * comparison was generated -- so the table and the verdict above it cannot
   * disagree. Empty for a room with no item graded on both sides, and for a
   * comparison generated before items were compared.
   */
  items?: ComparisonReportItem[];
  /**
   * New or worse damage the office confirmed from the move-out recording, by
   * finding title: listed with the items new since move-in.
   */
  fromRecording?: string[];
  moveIn: ComparisonReportAreaSide | null;
  moveOut: ComparisonReportAreaSide | null;
}

/** One checklist item at move-in and at move-out; see `AdminComparisonItem`. */
export interface ComparisonReportItem {
  itemId: string;
  label: string;
  moveIn: AdminComparisonItemSide | null;
  moveOut: AdminComparisonItemSide | null;
  change: ComparisonItemChange;
  cleaning: 'NEEDS_CLEANING' | 'ALREADY_DIRTY' | null;
}

/**
 * Move-in beside move-out, for one move-out inspection.
 *
 * `photos[].contentPath` is the only environment-specific field: the console
 * serves it from the authenticated admin route, and a future share link would
 * serve the same structure through a token route. Nothing else here needs to
 * change to publish this document.
 */
export interface ComparisonReport {
  brand: PublicReportBrand;
  property: {
    name: string;
    addressLine1: string;
    unitName?: string | null;
    city: string;
    state: string;
    postalCode: string;
  };
  comparison: {
    id: string;
    version: number;
    overallCondition: string;
    summary: string;
    generatedAt: string;
  };
  moveIn: ComparisonReportSide;
  moveOut: ComparisonReportSide;
  areas: ComparisonReportArea[];
  generatedAt: string;
}

export interface AdminInspectionPhoto {
  id: string;
  roomId: string;
  roomName: string;
  findingId?: string | null;
  captureType: 'AREA_OVERVIEW' | 'FINDING_DETAIL' | 'SUPPORTING_EVIDENCE';
  sequenceNumber: number;
  label?: string | null;
  notes?: string | null;
  mimeType: string;
  width?: number | null;
  height?: number | null;
  capturedByName: string;
  capturedAt: string;
  contentPath: string;
}

export interface AdminInspectionMedia {
  id: string;
  roomId: string;
  roomName: string;
  floorName?: string | null;
  roomCompletionStatus: string;
  technicianName: string;
  mimeType: string;
  durationSeconds: number;
  recordingType: 'PRIMARY_AREA' | 'ADDITIONAL_ISSUE';
  label?: string | null;
  category?: string | null;
  uploadStatus: string;
  processingStatus: string;
  createdAt: string;
  contentPath: string;
  /** Signed poster-frame URL; null until processing has generated one. */
  thumbnailUrl?: string | null;
}

export interface AdminInspectionFinding {
  id: string;
  inspectionId: string;
  roomId: string;
  roomName: string;
  mediaId: string;
  findingType: string;
  category: string;
  title: string;
  description: string;
  baselineCondition: string;
  comparisonResult: string;
  videoTimestampStart: number;
  videoTimestampEnd: number;
  severity: string;
  possibleResponsibility: string;
  confidence: number;
  recommendedReview: string;
  reviewStatus: string;
  createdAt: string;
  lastReview?: {
    status: string;
    reason?: string | null;
    reasonCode?: FindingRejectReason | null;
    reviewerName: string;
    createdAt: string;
  } | null;
}

export interface AdminTechnician {
  id: string;
  email: string;
  displayName: string;
  isActive: boolean;
  createdAt: string;
  workload?: { current: number; inProgress: number; completed: number };
  assignments?: AdminAssignment[];
  isOnline?: boolean;
  lastSeenAt?: string | null;
  /** Detail only. E.164, or null when none is on file. */
  phone?: string | null;
  /** Detail only. Their pest control license number (2026-11-16), printed on Crystal Creek Pest's invoices. */
  pestLicenseNumber?: string | null;
  /** Detail only. The same account also holds console access. */
  hasConsoleAccess?: boolean;
}

export interface CreatedTechnicianAccount extends AdminTechnician {
  mustChangePassword: true;
  temporaryPassword: string;
  emailDeliveryStatus: MailDeliveryStatus;
}

export type MailDeliveryStatus = 'SENT' | 'NOT_CONFIGURED' | 'FAILED';

export interface MailDeliveryResult {
  status: MailDeliveryStatus;
  message: string;
}

export interface ProviderReadiness {
  provider: string;
  status: 'CONFIGURED' | 'NOT_CONFIGURED' | 'READY' | 'DEGRADED' | 'UNAVAILABLE' | 'ERROR';
  detail?: string;
}

export type AiProviderName = 'ANTHROPIC' | 'OPENAI';

export interface AiModelOption {
  id: string;
  name: string;
  tier: string;
  /** Published per-1M-token pricing, e.g. "$3 in / $15 out". */
  pricing?: string;
  /** One-line guidance on when this model fits the inspection workload. */
  description?: string;
  /** The tier we suggest for TexasRenters' transcript/finding workload. */
  recommended?: boolean;
}

export interface AiProviderConfiguration {
  provider: AiProviderName;
  displayName: string;
  modelId: string;
  models: AiModelOption[];
  hasApiKey: boolean;
  keySource: 'SETTINGS' | 'ENVIRONMENT' | 'NONE';
  credentialStatus: 'NOT_CONFIGURED' | 'UNVERIFIED' | 'VALID' | 'INVALID';
  lastValidatedAt: string | null;
  monthlyTokenBudget: number | null;
  balanceStatus: 'NOT_EXPOSED_BY_STANDARD_API_KEY';
  usage: {
    requests: number;
    inputTokens: number;
    outputTokens: number;
    totalTokens: number;
    remainingBudgetTokens: number | null;
    budgetPercentUsed: number | null;
    lastUsedAt: string | null;
  };
}

export interface AiSettings {
  activeProvider: AiProviderName;
  /** The AI checks findings against the recording's frames; off until switched on. */
  visualReviewEnabled?: boolean;
  keyStorageAvailable: boolean;
  usageWindow: { startsAt: string; endsAt: string };
  providers: AiProviderConfiguration[];
}

export interface PropertywareSyncRun {
  id: string;
  syncType: string;
  status: string;
  startedAt?: string | null;
  completedAt?: string | null;
  recordsFetched: number;
  recordsCreated: number;
  recordsUpdated: number;
  recordsUnchanged: number;
  recordsDeactivated: number;
  recordsFailed: number;
  pagesFetched: number;
  warnings: number;
}

export interface PropertywareSyncError {
  id: string;
  entityType: string;
  errorCode: string;
  sanitizedMessage: string;
  retryable: boolean;
  createdAt: string;
  resolvedAt?: string | null;
}

/**
 * The Jobber connection as the console sees it. Never carries tokens — the
 * backend selects these columns explicitly so a credential column added later
 * cannot start being served by accident.
 */
export interface JobberConnection {
  status: 'CONNECTED' | 'DISCONNECTED' | 'REAUTHORIZATION_REQUIRED';
  jobberAccountId?: string | null;
  jobberAccountName?: string | null;
  apiVersion?: string | null;
  connectedAt?: string | null;
  disconnectedAt?: string | null;
  lastRefreshedAt?: string | null;
  lastRefreshError?: string | null;
  lastSyncStartedAt?: string | null;
  lastSyncCompletedAt?: string | null;
  lastSyncError?: string | null;
  lastSyncVisitCount?: number | null;
  /**
   * Whether a run is in flight right now, from either side.
   *
   * The scheduler's own guard only covers its ticks; a sync launched from the
   * console runs outside it. This is derived from the two timestamps, so it
   * catches both.
   */
  syncInProgress?: boolean;
  /**
   * The background schedule, which is independent of the connection.
   *
   * Being connected does not mean anything is being imported — the scheduler is
   * off unless three environment variables agree. `nextRunAt` comes from the
   * cron expression itself rather than last-run plus interval, which drifts as
   * soon as a run is slow or skipped.
   */
  schedule?: {
    enabled: boolean;
    cron?: string | null;
    nextRunAt?: string | null;
    running: boolean;
  } | null;
}

/**
 * A Jobber property waiting to be tied to one of ours.
 *
 * `visitImports` is the count of visits held behind this row — the number that
 * says how much work is blocked, which is what makes the queue worth ordering.
 */
export interface JobberPropertyLink {
  id: string;
  jobberPropertyId: string;
  jobberClientName?: string | null;
  jobberAddress?: string | null;
  status: 'LINKED' | 'UNMATCHED' | 'AMBIGUOUS' | 'IGNORED';
  unresolvedReason?: string | null;
  propertywareBuildingId?: string | null;
  propertywareBuilding?: { id: string; name: string } | null;
  updatedAt: string;
  _count?: { visitImports: number };
}

/** A Jobber visit that did not become an inspection, and why. */
/**
 * Somebody Jobber assigns work to who cannot be assigned it here.
 *
 * A queue rather than a provisioner: creating the account stays a person's
 * decision, because Jobber's user list would otherwise decide who can sign into
 * this console, and what they would reach is tenant records and photographs of
 * people's homes.
 */
export interface JobberAssignee {
  name?: string | null;
  email?: string | null;
  /** Every Jobber visit naming them, inspection or not. */
  visits: number;
  /**
   * The inspections left with nobody named, which is the number that matters.
   *
   * Narrower than the visit count, and deliberately. A visit can name several
   * people and the first recognised one is assigned, so an unknown name beside
   * a known one costs nothing. Most of these people do cleaning and repairs,
   * which never become inspections at all.
   */
  unassignedInspections: number;
  /** The day of their most recent Jobber visit, or null for unscheduled work. */
  lastVisitOn?: string | null;
  accountState: 'NONE' | 'DEACTIVATED' | 'NOT_A_TECHNICIAN';
}

export interface JobberVisitImport {
  id: string;
  jobberVisitId: string;
  jobberJobId?: string | null;
  status: 'PENDING' | 'IMPORTED' | 'UNMATCHED_PROPERTY' | 'REJECTED' | 'IGNORED';
  failureCode?: string | null;
  failureMessage?: string | null;
  attempts: number;
  lastAttemptAt?: string | null;
  inspectionId?: string | null;
  link?: {
    id: string;
    jobberAddress?: string | null;
    jobberClientName?: string | null;
    status: string;
  } | null;
}

/** Counts returned by a manual sync run, shown back to whoever pressed it. */
export interface JobberSyncResult {
  correlationId: string;
  visitsSeen: number;
  imported: number;
  rescheduled: number;
  unmatched: number;
  rejected: number;
  /** Already finished in Jobber, so deliberately not imported. */
  alreadyComplete: number;
  /** Typed, but a type this integration does not import (filter delivery). */
  notSynced: number;
  /** Technicians copied across from Jobber this run. */
  assigned: number;
  /** Inspections closed here because Jobber says the visit is finished. */
  completedFromJobber: number;
  /** Inspections taken off their day because Jobber has the visit on none: deleted there, or moved to Unscheduled. */
  withdrawn: number;
  skipped: number;
}

/** The kinds of visit the dashboard's schedule chart tells apart; everything else is OTHER. */
export const OUTLOOK_VISIT_TYPES = ['OCCUPIED', 'MOVE_OUT', 'MOVE_IN', 'HVAC', 'OTHER'] as const;
export type OutlookVisitType = (typeof OUTLOOK_VISIT_TYPES)[number];

/** How many calendar days the schedule chart looks ahead, from the Monday of this week. */
export const OUTLOOK_DAYS = 42;

/** One Texas day of the schedule ahead. */
export interface OutlookDay {
  /** `YYYY-MM-DD`. */
  date: string;
  /** Visits on the calendar that day, cancelled ones left out, by kind. */
  booked: Record<OutlookVisitType, number>;
  /** Of those, the ones already done. */
  done: number;
  /** Stops a quarter plan puts on that day that are not booked yet. */
  planned: number;
}

/** A point on a quarter's running total: by the end of `date`, `count` in all. */
export interface OutlookRunningTotal {
  date: string;
  count: number;
}

/** One quarter's benefit-package plan, as the dashboard draws it. */
export interface OutlookQuarter {
  planId: string;
  /** `Q4 2026`. */
  label: string;
  phase: 'PAST' | 'CURRENT' | 'NEXT';
  planStatus: 'DRAFT' | 'PUBLISHING' | 'PUBLISHED' | 'PUBLISH_FAILED';
  /** The plan's first day and the quarter's last, `YYYY-MM-DD`. */
  startsOn: string;
  endsOn: string;
  /**
   * What `total` counts. PROPERTIES: every property in the benefit package,
   * read as the plan's Coverage tab reads it, one visit speaking for each --
   * this quarter and the next. VISITS: the plan's stops, excluded ones left
   * out -- a closed quarter, whose package was not today's.
   */
  counts: 'PROPERTIES' | 'VISITS';
  /** The five below add up to it. */
  total: number;
  done: number;
  booked: number;
  planned: number;
  notScheduled: number;
  /** Properties in the package with no visit this quarter: never planned, or taken out. Always 0 for VISITS. */
  noVisit: number;
  /** Visits whose day is before today, done or not: where the plan says the quarter should be. */
  dueByToday: number;
  /** Running totals by day, only the days a total moved: the plan's days, and the days work was done. */
  plan: OutlookRunningTotal[];
  progress: OutlookRunningTotal[];
}

export interface OutlookTechnicianLoad {
  /** Null: visits with nobody on them. */
  technicianId: string | null;
  name: string;
  visits: number;
}

/** The dashboard's forward view: the schedule ahead and each quarter's plan. */
export interface AdminDashboardOutlook {
  /** Today in Texas, `YYYY-MM-DD`. */
  today: string;
  /** `OUTLOOK_DAYS` consecutive days, from the Monday of this week. */
  days: OutlookDay[];
  todayCounts: { total: number; done: number; inProgress: number };
  /** Visits on the calendar today and the six days after, and in the seven days before today. */
  next7: number;
  previous7: number;
  /** The day of the first upcoming visit with nobody on it. */
  earliestUnassignedOn: string | null;
  /** The working days `technicianLoad` covers, and who holds how many visits on them. */
  loadDays: string[];
  technicianLoad: OutlookTechnicianLoad[];
  /** Last quarter, this one and the next, where a plan exists; oldest first. */
  quarters: OutlookQuarter[];
}

/**
 * A handed-over work order as the maintenance app last sent it, for the
 * console's work order dialog (the office, 2026-11-21: the same design as the
 * maintenance app's work order modal). Read from the stored hand-off; nothing
 * here is edited in this app.
 */
export interface AdminWorkOrder {
  number: number | null;
  propertywareId: string | null;
  url: string | null;
  status: string | null;
  serviceStatus: string | null;
  priority: string | null;
  isEmergency: boolean | null;
  category: string | null;
  type: string | null;
  source: string | null;
  description: string | null;
  specificLocation: string | null;
  authorizedToEnter: string | null;
  zone: string | null;
  occupied: boolean;
  costEstimate: number | null;
  createdDate: string | null;
  approvedDate: string | null;
  dateToEnter: string | null;
  scheduledEndDate: string | null;
  address: string | null;
  tenants: Array<{ name: string | null; phone: string | null; email: string | null }>;
  vendors: Array<{ name: string | null; inHouse: boolean }>;
  approval: {
    rule: string | null;
    threshold: number;
    estimate: number | null;
    recordedBy: string | null;
    recordedAt: string | null;
    aiConfidence: number | null;
    summary: string | null;
    problems: Array<{ item: string; decision: 'approved' | 'declined' | 'not_mentioned'; evidence: string | null }>;
  } | null;
  /** The work order's Notes tab in the maintenance app, oldest first. */
  notes: Array<{ subject: string | null; body: string; author: string | null; date: string | null; isPrivate: boolean }>;
  /** The maintenance app's AI summary of the tenant, owner and vendor messages. */
  messagesSummary: { summary: string; messagesRead: number; readAt: string | null } | null;
  receivedAt: string;
  /**
   * What the AI read the work order as, and who that sent -- or why nobody.
   * The AI only names the job types; the technician is picked by the office's
   * ranking rule. Absent until the work order has been matched.
   */
  matching?: AdminWorkOrderMatching | null;
}

export type WorkOrderMatchingOutcome =
  | 'ASSIGNED'
  /** Trial: who would have been assigned. Nobody was. */
  | 'SUGGESTED'
  | 'ALREADY_ASSIGNED'
  | 'NO_FIT'
  | 'LOW_CONFIDENCE'
  | 'AI_FAILED'
  | 'DAILY_LIMIT'
  | 'NOT_CONFIGURED';

export interface AdminWorkOrderMatching {
  outcome: WorkOrderMatchingOutcome;
  /** Who was picked and on what, or why nobody was. */
  reason: string;
  /** The AI's one-sentence reading of the problem. */
  summary: string | null;
  /** Job type names from the office's skill list. */
  skills: string[];
  scope: 'MINOR' | 'MAJOR' | null;
  confidence: number | null;
  matchedAt: string;
}

/** Whether matching assigns, or only records who it would assign (the trial). */
export interface WorkOrderMatchingStatus {
  live: boolean;
  /** suggest: recorded only; calendar: assigned here and nothing sent or told (the test); assign: assigned, told and sent. */
  mode?: 'suggest' | 'calendar' | 'assign';
}

/** Loading the Technicians' Scope of Work sheet; `applied` false is the preview. */
export interface ScopeSheetImportResult {
  applied: boolean;
  skills: number;
  marks: number;
  /** Names on the sheet found among the active technicians. */
  found: string[];
  /** Names on the sheet with no active technician of that name: left out. */
  missing: string[];
}

/**
 * One technician on the work-order crew list. With nobody chosen, everyone is
 * `inCrew` and the matcher considers every active technician.
 */
export interface WorkOrderCrewEntry {
  technicianId: string;
  displayName: string;
  inCrew: boolean;
  /** Skills held, from the Scope of Work sheet or by hand. */
  skills: number;
}

/** One "check open work orders" press: how many were looked at, by outcome. */
export interface OpenWorkOrderCheckResult {
  checked: number;
  outcomes: Partial<Record<WorkOrderMatchingOutcome, number>>;
}
