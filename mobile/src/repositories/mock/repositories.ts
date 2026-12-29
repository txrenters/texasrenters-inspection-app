import { jobStockProblem, jobStockTaken, taskBlocker, TASK_BLOCKER_WORDS, type JobStock, type MyTrucks, type NavigationLeg, type PhoneCatalogItem, type PhoneCounts, type SavePhoneCountResult, type TechnicianTask, type TechnicianTasks, type ChecklistAnswer, type OfficeJobNotes, type OtherMaterialInput, type OtherMaterials, type VisitChecklistFill, type VisitChecklists, type VisitNotes } from '@texasrenters/shared';

import type {
  AddAreaInput,
  AuthRepository,
  FindingKind,
  FindingRepository,
  FloorPlanRepository,
  HomeRepository,
  InspectionListFilters,
  InspectionPage,
  InspectionRepository,
  JobDayCount,
  MediaRepository,
  PropertyRepository,
  CountRepository,
  StockRepository,
  TaskRepository,
  TechnicianHome,
  UploadRepository,
  VisitPhotoToSend,
  VisitWorkRepository,
} from '../contracts';
import type { PendingSlip, RefusedSlip } from '../../utils/job-stock';
import type { PendingAsk, RefusedAsk } from '../../utils/truck-stock';
import type { PendingCount, RefusedCount } from '../../utils/truck-count';
import { INSPECTION_PAGE_SIZE } from '../contracts';
import type {
  DemoRole,
  DemoUser,
  Finding,
  Inspection,
  InspectionRoom,
  InspectionStatus,
  LocalMedia,
} from '../../domain/models';
import { useDemoStore } from '../../stores/demo.store';
import { isRoomSummary } from '../../utils/ai-review';
import { texasToday } from '../../utils/job-day';
import { demoUsers, inspections, properties, rooms } from './data';
import { houstonNavigationLeg } from './nav-fixtures';

async function mockDelay() {
  if (process.env.NODE_ENV === 'test') return;
  await new Promise((resolve) => setTimeout(resolve, 280 + Math.round(Math.random() * 180)));
}

function ensureMockAvailable() {
  if (useDemoStore.getState().mockErrorEnabled) {
    throw new Error('Demo data is temporarily unavailable. Turn off the mock error in Settings.');
  }
}

function required<T>(value: T | undefined, label: string): T {
  if (!value) throw new Error(`${label} is unavailable in this demo.`);
  return value;
}

function mergedRoom(room: InspectionRoom) {
  return { ...room, ...useDemoStore.getState().roomOverrides[room.id] };
}

export class MockAuthRepository implements AuthRepository {
  async listDemoUsers() {
    await mockDelay();
    return demoUsers;
  }
  async signIn(role: DemoRole) {
    await mockDelay();
    const user = required(
      demoUsers.find((candidate) => candidate.role === role),
      'Demo user',
    );
    useDemoStore.getState().selectUser(user.id);
    return user;
  }
  async signInWithPassword(): Promise<DemoUser> {
    throw new Error('Email sign-in is available only in API mode.');
  }
  async changeRequiredPassword() {
    throw new Error('Temporary passwords are unavailable in Demo Mode.');
  }
  async resetPassword() {
    throw new Error('Password reset is available only in API mode.');
  }
  async currentUser() {
    const id = useDemoStore.getState().selectedUserId;
    return demoUsers.find((candidate) => candidate.id === id) ?? null;
  }
  async signOut() {
    useDemoStore.getState().signOut();
  }
}

export class MockPropertyRepository implements PropertyRepository {
  async list() {
    await mockDelay();
    ensureMockAvailable();
    return properties;
  }
  async get(id: string) {
    await mockDelay();
    ensureMockAvailable();
    return required(
      properties.find((property) => property.id === id),
      'Property',
    );
  }
}

export class MockInspectionRepository implements InspectionRepository {
  /**
   * No route from a fixture. A route is measured from a live position, and
   * inventing one would put a plausible-looking drive time in front of somebody
   * with no way to tell it was fabricated.
   */
  async route() {
    return {
      technicianId: 'mock-technician',
      origin: null,
      stops: [],
      legs: [],
      totalDistanceMeters: 0,
      totalDurationSeconds: 0,
      unroutable: [],
      geometry: [],
      history: { stops: [], geometry: [] },
      originKind: null,
      originOutsideServiceArea: false,
      airTravel: null,
    };
  }
  /**
   * The Houston fixture, so the navigation screen can be driven with no backend.
   *
   * A leg, unlike the day route above, *can* honestly be faked: it is a drawn
   * line, not a measurement of where somebody is, and every judgement the screen
   * makes about it is arithmetic that works the same on a fixture as on a real
   * one. The route above stays empty for the opposite reason -- an invented
   * drive time would look exactly like a real one with nothing to say it was
   * not.
   *
   * `from` is the caller's actual position and `drawnAt` is now, because the
   * screen distinguishes a fresh leg from a held one by that field. The
   * polyline still starts at the fixture's own origin: demo mode is not
   * pretending to have routed from where the phone is.
   */
  async navigationLeg(
    toInspectionId: string,
    from: { latitude: number; longitude: number },
  ): Promise<NavigationLeg | null> {
    await mockDelay();
    ensureMockAvailable();
    return {
      ...houstonNavigationLeg,
      toStopId: toInspectionId,
      from: [from.latitude, from.longitude],
      drawnAt: new Date().toISOString(),
    };
  }
  /**
   * No tiles in demo mode.
   *
   * Mirrors `MockMediaRepository.playback`: there is no Google account behind a
   * demo build, so the honest answer is that the map cannot be drawn. The
   * screen shows the route line on a plain background and says so, which is
   * also what a deployment with no map credentials gets.
   */
  async mapSession() {
    return null;
  }
  async dashboard() {
    await mockDelay();
    ensureMockAvailable();
    const uploads = useDemoStore.getState().uploads;
    return {
      today: inspections.filter((item) => item.scheduledAt.startsWith('2026-07-17')).length,
      inProgress: inspections.filter((item) => item.status === 'IN_PROGRESS').length,
      completed: inspections.filter((item) => item.status === 'COMPLETED').length,
      pendingUploads: uploads.filter((item) => item.status !== 'COMPLETED').length,
      assignments: inspections.filter((item) => item.scheduledAt.startsWith('2026-07-17')),
      recent: inspections.filter((item) => item.status === 'COMPLETED').slice(0, 2),
    };
  }
  async listPage(filters: InspectionListFilters = {}): Promise<InspectionPage> {
    await mockDelay();
    ensureMockAvailable();
    const search = filters.search?.trim().toLowerCase();
    // Mirrors the server: filter first, then slice. Filtering after the slice
    // is the bug this whole change is about, so the demo must not model it.
    const day = (inspection: Inspection) => inspection.scheduledAt.slice(0, 10);
    const matched = inspections
      .filter(
        (inspection) =>
          (!filters.statuses?.length || filters.statuses.includes(inspection.status)) &&
          (!search || inspection.property.address.toLowerCase().includes(search)) &&
          (!filters.scheduledOn || day(inspection) === filters.scheduledOn) &&
          (!filters.scheduledBefore || day(inspection) < filters.scheduledBefore),
      )
      .sort((a, b) =>
        filters.order === 'recent'
          ? b.scheduledAt.localeCompare(a.scheduledAt)
          : a.scheduledAt.localeCompare(b.scheduledAt),
      );
    const page = filters.page ?? 1;
    const pageSize = filters.pageSize ?? INSPECTION_PAGE_SIZE;
    return {
      items: matched.slice((page - 1) * pageSize, page * pageSize),
      page,
      pageSize,
      total: matched.length,
      totalPages: Math.max(1, Math.ceil(matched.length / pageSize)),
    };
  }
  async jobDays(range: { from: string; to: string; statuses?: readonly InspectionStatus[] }) {
    await mockDelay();
    const counts = new Map<string, JobDayCount>();
    for (const inspection of inspections) {
      const day = inspection.scheduledAt.slice(0, 10);
      if (day < range.from || day > range.to) continue;
      if (range.statuses?.length && !range.statuses.includes(inspection.status)) continue;
      const entry = counts.get(day) ?? { day, total: 0, open: 0 };
      entry.total += 1;
      if (inspection.status === 'SCHEDULED' || inspection.status === 'IN_PROGRESS') entry.open += 1;
      counts.set(day, entry);
    }
    return [...counts.values()].sort((a, b) => a.day.localeCompare(b.day));
  }
  async list(filters: InspectionListFilters = {}) {
    return (await this.listPage(filters)).items;
  }
  async get(id: string) {
    await mockDelay();
    ensureMockAvailable();
    return required(
      inspections.find((inspection) => inspection.id === id),
      'Inspection',
    );
  }
  async context(id: string) {
    const inspection = await this.get(id);
    const property = required(
      properties.find((item) => item.id === inspection.propertyId),
      'Property',
    );
    const inspectionRooms = await this.rooms(id);
    const pendingReviewCount = Object.values(useDemoStore.getState().findings).filter(
      (finding) => finding.inspectionId === id && finding.reviewStatus === 'PENDING_REVIEW',
    ).length;
    return { inspection, property, rooms: inspectionRooms, pendingReviewCount };
  }
  async report(id: string) {
    const context = await this.context(id);
    const allFindings = Object.values(useDemoStore.getState().findings).filter(
      (finding) => finding.inspectionId === id,
    );
    const snapshots = useDemoStore.getState().snapshots ?? [];
    const reportRooms = context.rooms.map((room) => {
      const roomFindings = allFindings.filter((finding) => finding.roomId === room.id);
      return {
        ...room,
        // Demo mode has no server, so local snapshots stand in for the count.
        photoCount: snapshots.filter((snapshot) => snapshot.roomId === room.id).length,
        summary:
          roomFindings.find((finding) => finding.title === 'Room condition summary')?.observation ??
          null,
        findings: roomFindings
          .filter((finding) => finding.title !== 'Room condition summary')
          .map((finding) => ({
            id: finding.id,
            findingType: 'POSSIBLE_NEW_DAMAGE' as const,
            title: finding.title,
            category: finding.category,
            severity: finding.severity,
            comparisonResult: finding.comparisonResult,
            confidence: finding.confidence,
            description: finding.observation,
            recommendedReview: finding.recommendedReview,
            reviewStatus: finding.reviewStatus,
          })),
      };
    });
    const finished = reportRooms.filter((room) =>
      ['COMPLETED', 'SKIPPED', 'RECORDING_SAVED'].includes(room.completionStatus),
    );
    return {
      inspection: context.inspection,
      property: context.property,
      generatedAt: new Date().toISOString(),
      rooms: reportRooms,
      totals: {
        rooms: reportRooms.length,
        finishedRooms: finished.length,
        summaries: reportRooms.filter((room) => room.summary).length,
        defectFindings: reportRooms.reduce((sum, room) => sum + room.findings.length, 0),
        photos: reportRooms.reduce((sum, room) => sum + room.photoCount, 0),
        pendingReviewCount: context.pendingReviewCount,
      },
    };
  }
  async start(id: string) {
    return this.get(id);
  }
  async complete(id: string, _servicesReport?: unknown, _closingComments?: unknown) {
    return this.get(id);
  }
  async saveServices(id: string, _servicesReport?: unknown) {
    return this.get(id);
  }
  async filtersArea(id: string) {
    return `mock-filters-area:${id}`;
  }
  async serviceArea(id: string, service: string) {
    return `mock-${service}-area:${id}`;
  }
  async couldNotAccess(id: string, _reason?: string) {
    return this.get(id);
  }
  async visitClock() {
    return [];
  }
  async rooms(inspectionId: string) {
    await mockDelay();
    ensureMockAvailable();
    return rooms
      .filter((room) => room.inspectionId === inspectionId)
      .map(mergedRoom)
      .sort((a, b) => a.order - b.order);
  }
  async room(roomId: string) {
    await mockDelay();
    ensureMockAvailable();
    return mergedRoom(
      required(
        rooms.find((room) => room.id === roomId),
        'Room',
      ),
    );
  }
  async roomChecklist() {
    await mockDelay();
    // Mock mode has no admin-authored lists; the caller falls back to the
    // generated checklist, which is the same path a real unconfigured area takes.
    return [];
  }
  async evidenceRequests() {
    await mockDelay();
    // Demo mode has no reviewer to raise one.
    return [];
  }
  async openEvidenceRequests() {
    await mockDelay();
    // Same reason: nobody in demo mode can ask for more evidence.
    return [];
  }
  async resolveEvidenceRequest() {
    await mockDelay();
  }
  async recordChecklistItem() {
    await mockDelay();
    // Nothing to score against without authored items — see roomChecklist.
  }
  async updateArea(roomId: string) {
    await mockDelay();
    return this.room(roomId);
  }
  async addArea(inspectionId: string, input: AddAreaInput) {
    await mockDelay();
    ensureMockAvailable();
    const siblings = rooms.filter((room) => room.inspectionId === inspectionId);
    const id = `mock-area-${siblings.length + 1}-${input.name.trim().replace(/\s+/g, '-').toLowerCase()}`;
    const room: InspectionRoom = {
      id,
      inspectionId,
      propertyAreaId: id,
      name: input.name.trim(),
      floorName: input.floorName?.trim() || 'Added areas',
      order: siblings.length + 1,
      isRequired: true,
      inspectionType: siblings[0]?.inspectionType ?? 'MOVE_OUT',
      baseline: {
        summary: 'Technician-added area.',
        condition: 'NOT_AVAILABLE',
        existingDefects: [],
        evidenceCount: 0,
      },
      completionStatus: 'NOT_STARTED',
      uploadStatus: 'PENDING',
      processingStatus: 'NOT_STARTED',
      environment: input.environment,
      category: input.category ?? null,
      source: 'TECHNICIAN',
      areaStatus: 'DRAFT',
    };
    rooms.push(room);
    return room;
  }
  async updateRoomNote(roomId: string, note: string) {
    useDemoStore.getState().updateRoom(roomId, { note });
    return this.room(roomId);
  }
  async removeRoom(roomId: string) {
    const room = await this.room(roomId);
    return { id: roomId, removed: true, name: room.name };
  }
  async skipRoom(roomId: string, reason?: string) {
    // The reason is optional now, and the refusal that used to live here went
    // with it: skipping is confirmed, not justified. See `TechnicianReasonDto`.
    useDemoStore.getState().updateRoom(roomId, {
      completionStatus: 'SKIPPED',
      skipReason: reason?.trim() || undefined,
    });
    return this.room(roomId);
  }
  async reopenRoom(roomId: string) {
    useDemoStore.getState().updateRoom(roomId, { completionStatus: 'NOT_STARTED' });
    return this.room(roomId);
  }
  async replaceRoomEvidence() {
    // The demo keeps no server photographs to remove.
  }
  async completeRoom(roomId: string) {
    const room = await this.room(roomId);
    if (room.uploadStatus !== 'COMPLETED') {
      throw new Error('Save and upload a room recording before marking this room complete.');
    }
    useDemoStore.getState().updateRoom(roomId, { completionStatus: 'COMPLETED' });
    return this.room(roomId);
  }
  async confirmRoomSummary(roomId: string) {
    // Mirrors the server's idempotency: the first confirmation's timestamp is
    // the record of when the technician actually read it, so re-confirming
    // must not move it.
    const room = await this.room(roomId);
    if (room.summaryConfirmedAt) return room;
    useDemoStore
      .getState()
      .updateRoom(roomId, { summaryConfirmedAt: new Date().toISOString() });
    return this.room(roomId);
  }
}

export class MockFloorPlanRepository implements FloorPlanRepository {
  async get() {
    return null;
  }
  async rooms(propertyId: string, inspectionId: string) {
    required(
      properties.find((property) => property.id === propertyId),
      'Property',
    );
    return new MockInspectionRepository().rooms(inspectionId);
  }
}

export class MockMediaRepository implements MediaRepository {
  async playback(mediaId: string) {
    // Demo mode has no Cloudflare account; a recording is simply not playable.
    return {
      videoId: mediaId,
      provider: 'cloudflare_stream' as const,
      status: 'processing' as const,
    };
  }

  async listForRoom(roomId: string) {
    await mockDelay();
    return useDemoStore.getState().media.filter((item) => item.roomId === roomId);
  }
  async save(input: Omit<LocalMedia, 'id' | 'recordedAt'>) {
    await mockDelay();
    const media: LocalMedia = {
      ...input,
      id: `media-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      recordedAt: new Date().toISOString(),
    };
    useDemoStore.getState().saveMedia(media);
    return media;
  }
  async photosForRoom(roomId: string) {
    await mockDelay();
    // Demo mode has no server, so local snapshots stand in for server photos.
    return (useDemoStore.getState().snapshots ?? [])
      .filter((snapshot) => snapshot.roomId === roomId)
      .map((snapshot) => ({
        id: snapshot.id,
        roomId: snapshot.roomId,
        findingId: null,
        captureType: snapshot.captureType ?? ('AREA_OVERVIEW' as const),
        sequenceNumber: snapshot.sequenceNumber ?? null,
        label: null,
        capturedAt: snapshot.capturedAt ?? new Date().toISOString(),
        contentPath: snapshot.uri,
      }));
  }
}

export class MockUploadRepository implements UploadRepository {
  async list() {
    await mockDelay();
    return useDemoStore.getState().uploads;
  }
  async enqueue(media: LocalMedia) {
    const room = required(
      rooms.find((candidate) => candidate.id === media.roomId),
      'Room',
    );
    const inspection = required(
      inspections.find((candidate) => candidate.id === media.inspectionId),
      'Inspection',
    );
    const property = required(
      properties.find((candidate) => candidate.id === inspection.propertyId),
      'Property',
    );
    const item = {
      id: `upload-${media.id}`,
      mediaId: media.id,
      inspectionId: media.inspectionId,
      roomId: media.roomId,
      recordingType: media.recordingType ?? ('PRIMARY_AREA' as const),
      label: media.label,
      category: media.category,
      relatedFindingId: media.relatedFindingId,
      propertyAddress: media.propertyAddress ?? property.address,
      roomName: media.roomName ?? room.name,
      durationSeconds: media.durationSeconds,
      estimatedSizeMb: media.estimatedSizeMb,
      status: 'PENDING' as const,
      progress: 0,
      processingStatus: 'NOT_STARTED' as const,
      processingProgress: 0,
      createdAt: new Date().toISOString(),
      operationId: `upload:${media.id}`,
      __sync: { state: 'OFFLINE_PENDING' as const, operationId: `upload:${media.id}` },
    };
    useDemoStore.getState().enqueueUpload(item);
    return item;
  }
  async pause(id: string) {
    useDemoStore.getState().updateUpload(id, { status: 'PAUSED' });
  }
  async resume(id: string) {
    useDemoStore.getState().updateUpload(id, { status: 'PENDING', lastError: undefined });
  }
  async retry(id: string) {
    useDemoStore.getState().updateUpload(id, {
      status: 'PENDING',
      progress: 0,
      lastError: undefined,
    });
  }
  async retryProcessing(id: string) {
    useDemoStore.getState().updateUpload(id, {
      processingStatus: 'VIDEO_PROCESSING',
      processingProgress: 0,
    });
  }
  async remove(id: string) {
    useDemoStore.getState().removeUpload(id);
  }
  async tick() {
    useDemoStore.getState().tickUploads();
    return true;
  }
}

export class MockFindingRepository implements FindingRepository {
  async list(inspectionId?: string, kind: FindingKind = 'DEFECTS') {
    await mockDelay();
    ensureMockAvailable();
    const findings = Object.values(useDemoStore.getState().findings);
    const scoped = inspectionId
      ? findings.filter((item) => item.inspectionId === inspectionId)
      : findings;
    // Mirrors the server's `kind` filter so demo mode cannot drift from the
    // real API and hide a mixed-in summary bug.
    if (kind === 'SUMMARIES') return scoped.filter(isRoomSummary);
    if (kind === 'DEFECTS') return scoped.filter((item) => !isRoomSummary(item));
    return scoped;
  }
  async get(id: string) {
    await mockDelay();
    return required(useDemoStore.getState().findings[id], 'Finding');
  }
  private update(id: string, update: Partial<Finding>) {
    useDemoStore.getState().updateFinding(id, update);
    return this.get(id);
  }
  async approve(id: string) {
    return this.update(id, { reviewStatus: 'APPROVED' });
  }
  async edit(id: string, observation: string, notes: string) {
    if (!observation.trim()) throw new Error('The observation cannot be empty.');
    return this.update(id, {
      observation: observation.trim(),
      reviewerNotes: notes.trim(),
      reviewStatus: 'EDITED',
    });
  }
  async reject(id: string, reason: string) {
    if (!reason.trim()) throw new Error('A reason is required to reject a finding.');
    return this.update(id, { reviewStatus: 'REJECTED', reviewerNotes: reason.trim() });
  }
  async requestReinspection(id: string, reason: string) {
    if (!reason.trim()) throw new Error('A reason is required to request reinspection.');
    return this.update(id, {
      reviewStatus: 'REINSPECTION_REQUESTED',
      reviewerNotes: reason.trim(),
    });
  }
}

/** In-memory, so the demo build can exercise the screen without an API. */
export class MockHomeRepository implements HomeRepository {
  private home: TechnicianHome | null = null;

  async get() {
    return this.home;
  }

  async set(address: string) {
    const trimmed = address.trim();
    if (!trimmed) throw new Error('Enter an address.');
    this.home = { address: trimmed, matchedAddress: trimmed, latitude: 29.76, longitude: -95.37 };
    return this.home;
  }

  async clear() {
    this.home = null;
  }
}

/** Every item in use, in the demo build (2026-11-24): what a search or a scan finds. */
const DEMO_CATALOG: PhoneCatalogItem[] = [
  { itemId: 'demo-filter', code: 'FLT-0001', name: 'Filter 20x25x1', unit: 'each' },
  { itemId: 'demo-battery', code: 'PRT-0001', name: 'Battery, 9 V', unit: 'each' },
  { itemId: 'demo-alarm', code: 'SMK-0010', name: 'Smoke alarm, 10 year', unit: 'each' },
];

/**
 * In-memory, so the demo build can show a task without an API: one for today,
 * with its time tracked. Its photographs are counted, not kept, and nothing is
 * held for want of signal: there is no signal to want.
 */
export class MockTaskRepository implements TaskRepository {
  private task: TechnicianTask = {
    id: 'demo-task',
    title: 'Bring the tall ladder to the office',
    details: 'Leave it by the side door, and take a photo of where it is.',
    date: texasToday(),
    startAt: null,
    durationMinutes: 60,
    address: null,
    team: ['Demo Technician'],
    photoRequired: true,
    trackTime: true,
    startedAt: null,
    completedAt: null,
    photos: [],
  };

  async forDay(day: string): Promise<TechnicianTasks> {
    return { date: day, tasks: day === this.task.date ? [this.task] : [] };
  }

  async one(taskId: string): Promise<TechnicianTask> {
    if (taskId !== this.task.id) throw new Error('That task is not one of yours.');
    return this.task;
  }

  async start(taskId: string, at: string): Promise<TechnicianTask> {
    await this.one(taskId);
    if (!this.task.startedAt) this.task = { ...this.task, startedAt: at };
    return this.task;
  }

  async heldStart(): Promise<string | null> {
    return null;
  }

  async sendHeldStart(): Promise<TechnicianTask | null> {
    return null;
  }

  async addPhoto(taskId: string): Promise<TechnicianTask> {
    await this.one(taskId);
    const photo = { id: `demo-photo-${this.task.photos.length + 1}`, takenAt: new Date().toISOString(), takenBy: 'Demo Technician' };
    this.task = { ...this.task, photos: [...this.task.photos, photo] };
    return this.task;
  }

  async complete(taskId: string, at: string): Promise<TechnicianTask> {
    await this.one(taskId);
    const blocker = taskBlocker(this.task);
    if (blocker) throw new Error(TASK_BLOCKER_WORDS[blocker]);
    if (!this.task.completedAt) this.task = { ...this.task, completedAt: at };
    return this.task;
  }
}

/**
 * In-memory, so the demo build can exercise the truck count without an API:
 * one count of one truck, handed in once every line has a number.
 */
export class MockCountRepository implements CountRepository {
  private lines: PhoneCounts['counts'][number]['lines'] = [
    { lineId: 'demo-line-filter', itemId: 'demo-filter', code: 'FLT-0001', name: 'Filter 20x25x1', unit: 'each', counted: null, second: false },
    { lineId: 'demo-line-battery', itemId: 'demo-battery', code: 'PRT-0001', name: 'Battery, 9 V', unit: 'each', counted: null, second: false },
  ];
  private handedIn = false;

  async mine(): Promise<PhoneCounts> {
    return { counts: this.handedIn ? [] : [{ id: 'demo-count', number: 'CNT-DEMO', title: 'Monthly count', place: { id: 'demo-truck', name: 'Truck 1' }, lines: this.lines }], catalog: DEMO_CATALOG };
  }

  async save(count: PendingCount): Promise<SavePhoneCountResult> {
    // What was found and not listed becomes a line, as the server does (2026-11-24).
    for (const found of count.found ?? []) {
      if (this.lines.some((line) => line.itemId === found.itemId)) continue;
      const item = DEMO_CATALOG.find((one) => one.itemId === found.itemId);
      if (item) this.lines.push({ lineId: `demo-line-${item.itemId}`, itemId: item.itemId, code: item.code, name: item.name, unit: item.unit, counted: found.counted, second: false });
    }
    this.lines = this.lines.map((line) => ({ ...line, counted: count.lines.find((sent) => sent.lineId === line.lineId)?.counted ?? line.counted }));
    this.handedIn = count.handIn;
    return { ...(await this.mine()), outcome: count.handIn ? 'handed-in' : 'saved', recounts: 0 };
  }

  async pending(): Promise<PendingCount | null> {
    return null;
  }

  async refused(): Promise<RefusedCount[]> {
    return [];
  }

  async dismissRefusal(): Promise<void> {}
}

/**
 * In-memory, so the demo build can exercise the Materials screen without an
 * API: one truck with a few things in it, and the same rules the server keeps.
 */
export class MockStockRepository implements StockRepository {
  private truck: JobStock['stock'] = [
    { placeId: 'demo-truck', itemId: 'demo-filter', code: 'FLT-0001', name: 'Filter 20x25x1', unit: 'each', quantity: 12 },
    { placeId: 'demo-truck', itemId: 'demo-battery', code: 'PRT-0001', name: 'Battery, 9 V', unit: 'each', quantity: 8 },
  ];
  private slips = new Map<string, JobStock['slips']>();

  private asks: MyTrucks['trucks'][number]['asks'] = [];

  async forJob(inspectionId: string): Promise<JobStock> {
    const slips = this.slips.get(inspectionId) ?? [];
    return { places: [{ id: 'demo-truck', name: 'Truck 1' }], stock: this.truck.filter((item) => item.quantity > 0), slips, taken: jobStockTaken(slips), catalog: DEMO_CATALOG };
  }

  async myTrucks(): Promise<MyTrucks> {
    const kept: Record<string, number> = { 'demo-filter': 16, 'demo-battery': 6 };
    return {
      trucks: [
        {
          id: 'demo-truck',
          name: 'Truck 1',
          mine: true,
          lastCountedOn: null,
          items: this.truck.map((item) => ({ itemId: item.itemId, code: item.code, name: item.name, unit: item.unit, onHand: item.quantity, keepAtLeast: kept[item.itemId] ?? null })),
          asks: this.asks,
        },
      ],
      slips: [...this.slips.values()].flat().map((slip) => ({ id: slip.id, number: slip.number, kind: slip.kind, at: slip.at, place: slip.place, job: null, lines: slip.lines.map((line) => ({ code: line.code, name: line.name, quantity: line.quantity })), reversed: slip.reversed, clientRequestId: slip.clientRequestId })),
      catalog: DEMO_CATALOG,
    };
  }

  async catalog(): Promise<PhoneCatalogItem[]> {
    return DEMO_CATALOG;
  }

  async ask(ask: PendingAsk): Promise<MyTrucks> {
    this.asks = [
      {
        id: ask.clientRequestId,
        place: { id: ask.placeId, name: ask.placeName },
        askedBy: { id: 'demo', name: 'You' },
        at: new Date().toISOString(),
        note: ask.note,
        status: 'ASKED',
        lines: ask.named.map((line) => ({ itemId: line.itemId, code: line.code, name: line.name, unit: 'each', quantity: line.quantity })),
        filled: null,
      },
      ...this.asks,
    ];
    return this.myTrucks();
  }

  async pendingAsks(): Promise<PendingAsk[]> {
    return [];
  }

  async refusedAsks(): Promise<RefusedAsk[]> {
    return [];
  }

  async dismissAskRefusal(): Promise<void> {}

  async refusedSlips(): Promise<RefusedSlip[]> {
    return [];
  }

  async record(slip: PendingSlip): Promise<JobStock> {
    const now = await this.forJob(slip.inspectionId);
    const available = slip.kind === 'RETURN' ? now.taken : this.truck;
    const problem = jobStockProblem(slip.kind, slip.lines, new Map(available.map((item) => [item.itemId, item.quantity])), (itemId) => slip.named.find((item) => item.itemId === itemId)?.name ?? 'that item');
    if (problem) throw new Error(problem);
    for (const line of slip.named) {
      const held = this.truck.find((item) => item.itemId === line.itemId);
      if (held) held.quantity += slip.kind === 'RETURN' ? line.quantity : -line.quantity;
    }
    const made = { id: slip.clientRequestId, number: `${slip.kind === 'RETURN' ? 'RT' : 'WD'}-DEMO`, kind: slip.kind, at: new Date().toISOString(), place: 'Truck 1', placeId: slip.placeId, reversed: false, lines: slip.named, clientRequestId: slip.clientRequestId };
    this.slips.set(slip.inspectionId, [made, ...now.slips]);
    return this.forJob(slip.inspectionId);
  }

  async pending(): Promise<PendingSlip[]> {
    return [];
  }

  async pendingSlips(): Promise<PendingSlip[]> {
    return [];
  }

  async refused(): Promise<RefusedSlip[]> {
    return [];
  }

  async dismissRefusal(): Promise<void> {}
}

/**
 * The demo's work order visit (2026-12-28): notes and photographs kept for as
 * long as the app is open, and one short checklist to fill in.
 */
export class MockVisitWorkRepository implements VisitWorkRepository {
  private readonly kept = new Map<string, VisitNotes>();
  private fill: VisitChecklistFill = {
    checklist: {
      id: 'demo-checklist',
      name: 'Repair',
      items: [
        { kind: 'SECTION', label: 'The work', options: [], required: false },
        { kind: 'DROPDOWN', label: 'Outcome', options: ['Repaired', 'Needs a part', 'Needs a contractor'], required: true },
        { kind: 'SHORT_ANSWER', label: 'Time spent', options: [], required: false },
        { kind: 'CHECKBOX', label: 'Tenant was home', options: [], required: false },
      ],
    },
    answers: [],
    savedAt: null,
    savedBy: null,
  };

  async notes(inspectionId: string): Promise<VisitNotes> {
    return this.kept.get(inspectionId) ?? { notes: [] };
  }

  async addNote(inspectionId: string, noteId: string, text: string): Promise<VisitNotes> {
    const now = await this.notes(inspectionId);
    if (now.notes.some((note) => note.id === noteId)) return now;
    const next = { notes: [...now.notes, { id: noteId, text, createdAt: new Date().toISOString(), by: 'Demo Technician', photos: [] }] };
    this.kept.set(inspectionId, next);
    return next;
  }

  async addPhoto(inspectionId: string, noteId: string, photo: VisitPhotoToSend): Promise<VisitNotes> {
    const now = await this.notes(inspectionId);
    const next = {
      notes: now.notes.map((note) =>
        note.id === noteId && !note.photos.some((kept) => kept.id === photo.idempotencyKey)
          ? { ...note, photos: [...note.photos, { id: photo.idempotencyKey, stage: photo.stage, createdAt: new Date().toISOString() }] }
          : note,
      ),
    };
    this.kept.set(inspectionId, next);
    return next;
  }

  /** The demo's office has left one note on the job. */
  async officeNotes(): Promise<OfficeJobNotes> {
    return {
      notes: [
        { id: 'demo-office-note', source: 'APP', text: 'The tenant asked to be the first visit of the day. Knock loudly: the bell does not work.', author: 'Demo Office', createdAt: '2026-12-28T15:00:00.000Z', files: 0 },
      ],
    };
  }

  private readonly others = new Map<string, OtherMaterials>();

  /** The demo keeps what is typed for as long as the app is open. */
  async otherMaterials(inspectionId: string): Promise<OtherMaterials> {
    return this.others.get(inspectionId) ?? { items: [] };
  }

  async addOtherMaterial(inspectionId: string, materialId: string, input: OtherMaterialInput): Promise<OtherMaterials> {
    const held = await this.otherMaterials(inspectionId);
    if (held.items.some((item) => item.id === materialId)) return held;
    const next = { items: [...held.items, { id: materialId, name: input.name, quantity: input.quantity, note: input.note ?? '', addedAt: new Date().toISOString(), by: 'You' }] };
    this.others.set(inspectionId, next);
    return next;
  }

  async removeOtherMaterial(inspectionId: string, materialId: string): Promise<OtherMaterials> {
    const next = { items: (await this.otherMaterials(inspectionId)).items.filter((item) => item.id !== materialId) };
    this.others.set(inspectionId, next);
    return next;
  }

  async checklists(): Promise<VisitChecklists> {
    return { checklists: [this.fill] };
  }

  async saveChecklist(_inspectionId: string, _checklistId: string, answers: ChecklistAnswer[]): Promise<VisitChecklistFill> {
    this.fill = { ...this.fill, answers, savedAt: new Date().toISOString(), savedBy: 'Demo Technician' };
    return this.fill;
  }
}
