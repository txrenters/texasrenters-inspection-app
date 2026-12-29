import type {
  ChecklistAnswer,
  OfficeJobNotes,
  OtherMaterialInput,
  OtherMaterials,
  VisitChecklistFill,
  VisitChecklists,
  VisitNotes,
  VisitPhotoStage,
  JobStock,
  PhoneCounts,
  SavePhoneCountResult,
  NavigationLeg,
  ReportableVisitService,
  RouteTimingSource,
  VisitServicesReport,
  MyTrucks,
  PhoneCatalogItem,
  TechnicianTask,
  TechnicianTasks,
} from '@texasrenters/shared';


import type { VideoPlaybackResponse } from '../media/playback-source';
import type { ClosingComments } from '../utils/closing-comments';
import type { PendingSlip, RefusedSlip } from '../utils/job-stock';
import type { PendingAsk, RefusedAsk } from '../utils/truck-stock';
import type { PendingCount, RefusedCount } from '../utils/truck-count';
import type {
  AreaEnvironment,
  ChecklistAssessment,
  ChecklistItemWithAssessment,
  EvidenceRequest,
  OpenEvidenceRequest,
  DashboardSummary,
  DemoRole,
  DemoUser,
  Finding,
  FloorPlanDocument,
  Inspection,
  InspectionContext,
  InspectionReport,
  InspectionRoom,
  InspectionStatus,
  LeaseSummary,
  LocalMedia,
  PortfolioSummary,
  Property,
  RoomPhoto,
  UnitSummary,
  UploadItem,
} from '../domain/models';

export interface AddAreaInput {
  name: string;
  environment: AreaEnvironment;
  category?: string;
  floorName?: string;
  notes?: string;
}

/**
 * Corrections to an area the technician added. Every field optional: this is a
 * correction, so sending only the name must not blank the rest.
 */
export interface UpdateAreaInput {
  name?: string;
  environment?: AreaEnvironment;
  category?: string | null;
  notes?: string;
}

export interface AuthRepository {
  listDemoUsers(): Promise<DemoUser[]>;
  signIn(role: DemoRole): Promise<DemoUser>;
  /**
   * `takeOver` ends the session on the technician's other device.
   *
   * Optional so the first attempt cannot carry it: a technician is refused
   * with SESSION_ALREADY_ACTIVE and only then offered this, so signing another
   * handset out is always something that was asked for.
   */
  signInWithPassword(email: string, password: string, takeOver?: boolean): Promise<DemoUser>;
  changeRequiredPassword(password: string): Promise<void>;
  resetPassword(email: string): Promise<void>;
  currentUser(): Promise<DemoUser | null>;
  signOut(): Promise<void>;
}

export interface PropertyRepository {
  list(): Promise<Property[]>;
  get(id: string): Promise<Property>;
}

export interface CatalogRepository {
  portfolios(): Promise<PortfolioSummary[]>;
  properties(portfolioId?: string): Promise<Property[]>;
  units(propertyId: string): Promise<UnitSummary[]>;
  leases(unitId: string): Promise<LeaseSummary[]>;
}

/**
 * How many inspections one page asks for.
 *
 * Lives with the contract rather than the API client so the demo repository can
 * share it without importing expo-file-system and a session along with it.
 *
 * The list pages rather than truncating now, so this is a batch size and not a
 * ceiling. It was effectively a ceiling before: `pageSize=25` with the server
 * ordering `scheduledAt: 'asc'` meant the twenty-five *oldest* records filled
 * the only page, and newly scheduled work never arrived at all.
 */
export const INSPECTION_PAGE_SIZE = 25;

/**
 * What the technician list endpoint filters by.
 *
 * `statuses` is plural because the screen's chips are groups: "Submitted"
 * covers every post-handover status. Sending the set means the server filters
 * and paginates, instead of the device slicing whatever arrived first.
 */
export interface InspectionListFilters {
  statuses?: readonly InspectionStatus[];
  search?: string;
  page?: number;
  pageSize?: number;
  /**
   * Only today's round.
   *
   * A flag rather than a date, because "today" is a fact about Texas and the
   * server owns it. A handset in another time zone -- or simply set wrong --
   * would otherwise ask for the wrong day and be given exactly what it asked
   * for.
   */
  dueToday?: boolean;
  /** One Texas day, `YYYY-MM-DD`: the day the Jobs calendar is on. */
  scheduledOn?: string;
  /** Everything before this day: the jobs still open from earlier days. */
  scheduledBefore?: string;
  /** `recent` for History, newest first; the round's order otherwise. */
  order?: 'schedule' | 'recent';
}

/** How many jobs a day holds, for a dot on the Jobs calendar. */
export interface JobDayCount {
  /** `YYYY-MM-DD`. */
  day: string;
  total: number;
  /** Still to do: assigned or in progress. */
  open: number;
}

/**
 * One page, with the server's `total` carried through.
 *
 * The total used to be dropped on the floor by a `z.object({ items })` schema,
 * so the list header could only ever count the rows it happened to be holding
 * and read "25 total" for a technician with hundreds of inspections.
 */
export interface InspectionPage {
  items: Inspection[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}

/**
 * The technician's day, ordered from where they are now.
 *
 * A suggestion. Nothing records whether it was followed, and it is recomputed
 * from wherever they actually are, so taking a different stop first simply
 * produces a different suggestion rather than putting anybody off-plan.
 */
export interface DayRouteStop {
  inspectionId: string;
  propertyId: string;
  propertyName: string;
  addressLine1: string;
  city: string;
  latitude: number;
  longitude: number;
}

export interface DayRouteLeg {
  fromStopId: string | null;
  toStopId: string;
  distanceMeters: number;
  durationSeconds: number;
}

/** One point of a drawn line, **`[latitude, longitude]`**. Latitude first, always. */
export type LatLngPoint = [number, number];

/** Which kind of starting point a route was drawn from; `HOME` is the office, from a server talking to older phones. */
export type RouteOriginKind = 'LIVE' | 'LAST_KNOWN' | 'OFFICE' | 'HOME';

export interface TechnicianDayRoute {
  technicianId: string;
  /** `recordedAt` is null for a route from the office, which has no moment to date. */
  origin: { latitude: number; longitude: number; recordedAt: string | null } | null;
  stops: DayRouteStop[];
  legs: DayRouteLeg[];
  totalDistanceMeters: number;
  totalDurationSeconds: number;
  /** Carried, not dropped: the inspection is still theirs, the address is not on a map. */
  unroutable: {
    inspectionId: string;
    propertyName: string;
    /** Why. Absent from a server too old to say which of the two it was. */
    reason?: 'NO_COORDINATES' | 'OUTSIDE_SERVICE_AREA';
  }[];
  /**
   * Which router timed the drive; absent from a server too old to say, null
   * from one naming a router this build does not know.
   */
  source?: RouteTimingSource | null;
  /**
   * The drive itself, along the road. Empty when it could not be drawn -- the
   * stops and the times are still worth having without the line.
   *
   * The server has been sending this all along; the phone's schema was
   * dropping it on the floor. Every field from here down is optional or
   * defaulted for the reason set out in `technician-route-schema.ts`: one
   * missing required field refuses the whole route, and `route()` has no cache
   * to fall back on.
   */
  geometry: LatLngPoint[];
  /** The day so far: finished stops in order, and the drive through them. */
  history: { stops: DayRouteStop[]; geometry: LatLngPoint[] };
  /** A route from the office is a different claim from a route from where they stand. */
  originKind?: RouteOriginKind | null;
  /** A position was reported and refused -- not the same as none being reported. */
  originOutsideServiceArea: boolean;
  /** Straight-line distance when no road route is possible. Carries no duration. */
  airTravel?: { inspectionId: string; distanceMeters: number } | null;
}

/** How the technician wants the map drawn. */
export interface MapSessionOptions {
  mapType: 'roadmap' | 'satellite' | 'terrain';
  theme: 'light' | 'dark';
  traffic: boolean;
}

/**
 * Where to fetch map tiles, and what has to be printed beside them.
 *
 * `tileUrlTemplate` points at **our** backend, never at the provider: it holds
 * the credential, so nothing in the bundle does. `{z}`, `{x}` and `{y}` are
 * left for the map to fill in. The request still needs this technician's
 * session header on it, exactly as the floor-plan document does.
 */
export interface MapTileSession {
  tileUrlTemplate: string;
  attribution: string;
  /**
   * Sent with every tile request.
   *
   * The tile route is proxied through our own API so that Google's key stays on
   * the server — a key in the bundle is a key anybody can read out of it. That
   * makes every tile an authenticated request, and a bare `<Image source={{uri}}>`
   * sends no credential: the whole map would answer 401 and render as an empty
   * grid with a route floating over it.
   *
   * Headers rather than a query parameter, because a credential in a URL ends up
   * in logs, in the image cache key, and in any crash report that captures it.
   */
  tileHeaders: Readonly<Record<string, string>>;
}

export interface InspectionRepository {
  /** Ordered stops for today. Never served from cache — see the API repository. */
  route(): Promise<TechnicianDayRoute>;
  /**
   * The drive to one stop, turn by turn, from where the technician is now.
   *
   * Bought a leg at a time rather than for the whole day: a ten-stop Houston
   * day is several hundred steps, each with its own polyline, for nine legs
   * nobody is driving yet. Null when the stop has no coordinate, or the router
   * will not draw it — a state to report, not an error to throw.
   *
   * Never cached, for the same reason `route` is not.
   */
  navigationLeg(
    toInspectionId: string,
    from: { latitude: number; longitude: number },
  ): Promise<NavigationLeg | null>;
  /**
   * Where to fetch map tiles from, and the attribution to print.
   *
   * Null when the deployment has no map credentials, which is a thing to say on
   * screen rather than a failure.
   */
  mapSession(options: MapSessionOptions): Promise<MapTileSession | null>;
  dashboard(): Promise<DashboardSummary>;
  listPage(filters?: InspectionListFilters): Promise<InspectionPage>;
  /** Jobs per day from `from` to `to`, both included; only days that hold any. */
  jobDays(range: {
    from: string;
    to: string;
    statuses?: readonly InspectionStatus[];
  }): Promise<JobDayCount[]>;
  list(filters?: InspectionListFilters): Promise<Inspection[]>;
  get(id: string): Promise<Inspection>;
  context(id: string): Promise<InspectionContext>;
  report(id: string): Promise<InspectionReport>;
  /** `startedAt`: when Start job was pressed, by this phone's clock. */
  start(id: string, startedAt?: string): Promise<Inspection>;
  /** `servicesReport` only for a visit that booked services; older builds sent none. */
  complete(
    id: string,
    servicesReport?: VisitServicesReport,
    closingComments?: Partial<ClosingComments>,
  ): Promise<Inspection>;
  /**
   * The job's checklist as it stands, saved while the job is still walked.
   *
   * Every tick, because the office asks the checklist at the start of the job
   * now (2026-09-18): a phone that dies at noon must not lose the morning.
   */
  saveServices(id: string, servicesReport: VisitServicesReport): Promise<Inspection>;
  /** The area this job's filter photographs are filed under, made on the first one. */
  filtersArea(id: string): Promise<string>;
  /** The area a service's optional photographs are filed under, made on the first one. */
  serviceArea(id: string, service: ReportableVisitService): Promise<string>;
  /** Nobody let the technician in, so the office books the whole visit again. */
  couldNotAccess(id: string, reason: string): Promise<Inspection>;
  /**
   * A press on a work order visit's clock (2026-12-21): Pause, Resume, or the
   * place of its start or end. Answers the visit's pauses as they now stand.
   */
  visitClock(
    id: string,
    press: { kind: 'START' | 'PAUSE' | 'RESUME' | 'COMPLETE'; latitude?: number; longitude?: number; accuracyMeters?: number },
  ): Promise<{ startedAt: string; endedAt: string | null }[]>;
  rooms(inspectionId: string): Promise<InspectionRoom[]>;
  room(roomId: string): Promise<InspectionRoom>;
  addArea(inspectionId: string, input: AddAreaInput): Promise<InspectionRoom>;
  /** Corrects an area this technician added; the server refuses the rest. */
  updateArea(roomId: string, input: UpdateAreaInput): Promise<InspectionRoom>;
  /** Administrator-authored coverage checklist; empty when none is configured. */
  roomChecklist(roomId: string): Promise<ChecklistItemWithAssessment[]>;
  /**
   * Records how one checklist item was found. The payload is the item's
   * complete assessment — an omitted axis is stored as unassessed, matching
   * the route's replace semantics.
   */
  recordChecklistItem(
    roomId: string,
    itemId: string,
    assessment: ChecklistAssessment,
  ): Promise<void>;
  /** Open requests from the office for more evidence on this inspection. */
  evidenceRequests(inspectionId: string): Promise<EvidenceRequest[]>;
  openEvidenceRequests(): Promise<OpenEvidenceRequest[]>;
  /** The technician's own call that a request is satisfied. */
  resolveEvidenceRequest(requestId: string): Promise<void>;
  updateRoomNote(roomId: string, note: string): Promise<InspectionRoom>;
  skipRoom(roomId: string, reason?: string): Promise<InspectionRoom>;
  /**
   * Takes a room off the inspection entirely — one the property does not have.
   *
   * Returns nothing to merge: the room is gone, so the caller invalidates
   * rather than patching an entity that no longer exists.
   */
  removeRoom(roomId: string): Promise<{ id: string; removed: boolean; name: string }>;
  completeRoom(roomId: string): Promise<InspectionRoom>;
  /** Change Evidence: a submitted area back to work, as if not yet submitted. */
  reopenRoom(roomId: string): Promise<InspectionRoom>;
  /** Removes an area's old photographs once new evidence replaces them. */
  replaceRoomEvidence(roomId: string, photoKeys: readonly string[], photoIds: readonly string[]): Promise<void>;
  /**
   * Records that the technician read the AI summary for an area and it matches
   * what they saw. Not finding review — approving or rejecting a finding is an
   * administrator action with no technician-side counterpart.
   */
  confirmRoomSummary(roomId: string): Promise<InspectionRoom>;
}

export interface FloorPlanRepository {
  get(propertyId: string): Promise<FloorPlanDocument | null>;
  rooms(propertyId: string, inspectionId: string): Promise<InspectionRoom[]>;
}

export interface MediaRepository {
  listForRoom(roomId: string): Promise<LocalMedia[]>;
  /**
   * Where and how to play one uploaded recording.
   *
   * Returns a signed edge URL rather than bytes: the backend never proxies the
   * video, and the token is short-lived so it is fetched when a technician
   * opens the recording rather than held.
   */
  playback(mediaId: string): Promise<VideoPlaybackResponse>;
  save(input: Omit<LocalMedia, 'id' | 'recordedAt'>): Promise<LocalMedia>;
  /**
   * Photos the server holds for this area.
   *
   * Distinct from the device's local snapshot store, which only knows about
   * captures made on this handset. A technician who reinstalled, switched
   * phones, or cleared the local cache still has their evidence — counting the
   * local store would tell them it was gone.
   */
  photosForRoom(roomId: string): Promise<RoomPhoto[]>;
}

export interface UploadRepository {
  list(): Promise<UploadItem[]>;
  enqueue(media: LocalMedia): Promise<UploadItem>;
  pause(id: string): Promise<void>;
  resume(id: string): Promise<void>;
  retry(id: string): Promise<void>;
  retryProcessing(id: string): Promise<void>;
  remove(id: string): Promise<void>;
  tick(): Promise<boolean>;
}

/**
 * The API stores the per-room AI summary as a finding row of its own
 * (`findingType: NO_CHANGE`, title "Room condition summary"), so an unfiltered
 * list mixes narrative summaries in with actual defects. Always ask for one.
 */
export type FindingKind = 'ALL' | 'DEFECTS' | 'SUMMARIES';

export interface FindingRepository {
  list(inspectionId?: string, kind?: FindingKind): Promise<Finding[]>;
  get(id: string, inspectionId?: string): Promise<Finding>;
  approve(id: string): Promise<Finding>;
  edit(id: string, observation: string, notes: string): Promise<Finding>;
  reject(id: string, reason: string): Promise<Finding>;
  requestReinspection(id: string, reason: string): Promise<Finding>;
}

/**
 * Where a technician's day starts, as they entered it.
 *
 * `matchedAddress` is what the geocoder understood, and it is shown back so a
 * wrong suburb is caught at the moment it is typed rather than on the first
 * morning's route.
 */
export interface TechnicianHome {
  address: string | null;
  matchedAddress?: string | null;
  latitude: number;
  longitude: number;
}

export interface HomeRepository {
  get(): Promise<TechnicianHome | null>;
  set(address: string): Promise<TechnicianHome>;
  clear(): Promise<void>;
}

/**
 * A job's materials (2026-11-19): what is in the truck, and what this
 * technician took for the job or put back. `pending` and `refused` are this
 * phone's own: slips it is still holding, and ones the server turned down
 * after it had kept them.
 */
export interface StockRepository {
  forJob(inspectionId: string): Promise<JobStock>;
  record(slip: PendingSlip): Promise<JobStock>;
  pending(inspectionId: string): Promise<PendingSlip[]>;
  refused(inspectionId: string): Promise<RefusedSlip[]>;
  dismissRefusal(clientRequestId: string): Promise<void>;
  /** My truck (2026-11-24): the trucks this technician may use, what is on them and has run low, their asks and latest slips. */
  myTrucks(): Promise<MyTrucks>;
  /** Every item in use, for a search on My truck and Ask for more; the copy kept with the last job's materials or count. */
  catalog(): Promise<PhoneCatalogItem[]>;
  ask(ask: PendingAsk): Promise<MyTrucks>;
  pendingAsks(): Promise<PendingAsk[]>;
  refusedAsks(): Promise<RefusedAsk[]>;
  dismissAskRefusal(clientRequestId: string): Promise<void>;
  /** Every slip the server refused after the phone had kept it, across jobs. */
  refusedSlips(): Promise<RefusedSlip[]>;
  /** Every slip this phone holds and has not sent, across jobs: My truck takes them off what is on the truck. */
  pendingSlips(): Promise<PendingSlip[]>;
}

/**
 * Counting a truck (2026-11-19): the counts the office opened that this
 * technician may count. `pending` and `refused` are this phone's own: what it
 * has counted and not yet sent, and counts the server turned down after it
 * had kept them.
 */
export interface CountRepository {
  mine(): Promise<PhoneCounts>;
  save(count: PendingCount): Promise<SavePhoneCountResult>;
  pending(countId: string): Promise<PendingCount | null>;
  refused(): Promise<RefusedCount[]>;
  dismissRefusal(countId: string): Promise<void>;
}

/** A photograph taken for a task, and the key that makes sending it twice one photograph. */
export interface TaskPhotoToSend {
  uri: string;
  idempotencyKey: string;
  mimeType?: string;
}

/**
 * The Schedule's tasks (2026-12-08): a title, instructions, perhaps a place,
 * a photograph before it is completed, and its time when the office asked for
 * it. There is no technician in these: the server knows who is asking.
 *
 * `start` keeps its time on the phone before it is sent, so the clock begins
 * with no signal; `heldStart` is that time while the server has not had it,
 * and `sendHeldStart` sends it (null when there is none to send).
 */
export interface TaskRepository {
  forDay(day: string): Promise<TechnicianTasks>;
  one(taskId: string): Promise<TechnicianTask>;
  start(taskId: string, at: string): Promise<TechnicianTask>;
  heldStart(taskId: string): Promise<string | null>;
  sendHeldStart(taskId: string): Promise<TechnicianTask | null>;
  addPhoto(taskId: string, photo: TaskPhotoToSend): Promise<TechnicianTask>;
  complete(taskId: string, at: string): Promise<TechnicianTask>;
}

/** A photograph taken on a work order's visit: when in the job it was taken, and the key that makes sending it twice one photograph. */
export interface VisitPhotoToSend {
  uri: string;
  idempotencyKey: string;
  stage: VisitPhotoStage;
  mimeType?: string;
}

/**
 * A work order's visit while it runs (2026-12-28): its notes with their
 * photographs, and the checklists the office put on it. Each is one request
 * to this app's own API; none reaches Jobber or a billed provider.
 */
export interface VisitWorkRepository {
  notes(inspectionId: string): Promise<VisitNotes>;
  /** `noteId` is made on the phone: the same note sent again is one note. */
  addNote(inspectionId: string, noteId: string, text: string): Promise<VisitNotes>;
  addPhoto(inspectionId: string, noteId: string, photo: VisitPhotoToSend): Promise<VisitNotes>;
  checklists(inspectionId: string): Promise<VisitChecklists>;
  saveChecklist(inspectionId: string, checklistId: string, answers: ChecklistAnswer[]): Promise<VisitChecklistFill>;
  /** The office's notes on the visit's job (2026-12-29): read-only, for a visit of any kind. */
  officeNotes(inspectionId: string): Promise<OfficeJobNotes>;
  /** What was used on the job that was not on the truck (2026-12-29): for a visit of any kind. */
  otherMaterials(inspectionId: string): Promise<OtherMaterials>;
  /** `materialId` is made on the phone: the same item sent again is one item. */
  addOtherMaterial(inspectionId: string, materialId: string, input: OtherMaterialInput): Promise<OtherMaterials>;
  removeOtherMaterial(inspectionId: string, materialId: string): Promise<OtherMaterials>;
}

export interface Repositories {
  auth: AuthRepository;
  properties: PropertyRepository;
  catalog: CatalogRepository;
  inspections: InspectionRepository;
  floorPlans: FloorPlanRepository;
  media: MediaRepository;
  uploads: UploadRepository;
  findings: FindingRepository;
  home: HomeRepository;
  stock: StockRepository;
  counts: CountRepository;
  tasks: TaskRepository;
  visitWork: VisitWorkRepository;
}
