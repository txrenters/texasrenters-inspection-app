// Required before the DTO is imported: its decorators read design-time type
// metadata, which does not exist until this polyfill has run.
import 'reflect-metadata';

import { InspectionStatus, Prisma } from '@prisma/client';
import { UserRole } from '@texasrenters/shared';

import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import type { AuthenticatedUser } from '../src/common/auth';
import { TechnicianInspectionListQueryDto } from '../src/technician/technician.dto';
import { TechnicianService } from '../src/technician/technician.service';

const technician: AuthenticatedUser = {
  id: '10000000-0000-4000-8000-000000000004',
  authUserId: 'auth-technician',
  organizationId: '10000000-0000-4000-8000-000000000001',
  displayName: 'Field Technician',
  roles: [UserRole.INSPECTION_TECHNICIAN],
  permissions: [],
  mustChangePassword: false,
  // Added with `principalType`; these fixtures are people, not integrations.
  principalType: 'USER',
};

function mediaProcessingDouble() {
  return { queue: jest.fn(), advanceInspection: jest.fn().mockResolvedValue(undefined) } as never;
}

describe('technician mobile data boundary', () => {
  it('builds the dashboard from bounded database summaries instead of a 100-row client filter', async () => {
    const prisma = {
      inspection: {
        groupBy: jest.fn().mockResolvedValue([
          { status: InspectionStatus.IN_PROGRESS, _count: { _all: 2 } },
          { status: InspectionStatus.COMPLETED, _count: { _all: 4 } },
        ]),
        count: jest.fn().mockResolvedValue(3),
        findMany: jest.fn().mockResolvedValue([]),
      },
      inspectionMedia: { count: jest.fn().mockResolvedValue(1) },
    };
    const service = new TechnicianService(
      prisma as never,
      {} as never,
      {} as never,
      mediaProcessingDouble(),
    );

    await expect(service.dashboard(technician)).resolves.toMatchObject({
      today: 3,
      inProgress: 2,
      completed: 4,
      pendingUploads: 1,
      assignments: [],
      recent: [],
    });
    expect(prisma.inspection.findMany).toHaveBeenCalledTimes(2);
    for (const [request] of prisma.inspection.findMany.mock.calls) {
      expect(request.take).toBeLessThanOrEqual(25);
      expect(request.select).toEqual(expect.any(Object));
    }
  });

  it('puts overdue and next-week work in the queue, not only today', async () => {
    // The home screen renders `assignments` under a heading called "Upcoming".
    // It was previously filtered to `scheduledAt` within today, so an
    // inspection created for tomorrow was invisible the moment it was saved,
    // and nothing overdue ever appeared either.
    const prisma = {
      inspection: {
        groupBy: jest.fn().mockResolvedValue([]),
        count: jest.fn().mockResolvedValue(0),
        findMany: jest.fn().mockResolvedValue([]),
      },
      inspectionMedia: { count: jest.fn().mockResolvedValue(0) },
    };
    const service = new TechnicianService(
      prisma as never,
      {} as never,
      {} as never,
      mediaProcessingDouble(),
    );

    await service.dashboard(technician);

    const [queueRequest] = prisma.inspection.findMany.mock.calls[0];
    // No bound in either direction. An inspection scheduled last week that is
    // still open has to keep appearing until it is dealt with, and one three
    // weeks out has to appear at all — a week's lookahead hid work a technician
    // had genuinely been assigned, with nothing on the screen to say why.
    // `take` is what bounds this query.
    expect(queueRequest.where.scheduledAt).toBeUndefined();
    expect(queueRequest.take).toBe(25);
    // Only work that still needs the technician — review states belong to the
    // administrator, not the field queue.
    expect(queueRequest.where.status).toEqual({
      in: [InspectionStatus.SCHEDULED, InspectionStatus.IN_PROGRESS],
    });
    expect(queueRequest.orderBy).toEqual({ scheduledAt: 'asc' });

    // The "today" tile still counts today alone.
    const [countRequest] = prisma.inspection.count.mock.calls[0];
    expect(countRequest.where.scheduledAt.gte).toEqual(expect.any(Date));
    expect(countRequest.where.scheduledAt.lt).toEqual(expect.any(Date));
  });

  /**
   * Home's map pins a visit (2026-12-21), so each job in the list says where
   * its property is: read from the building, where the routes already put it,
   * never asked of a provider here.
   */
  it('sends each job’s place on the map, and none for a property nobody has placed', async () => {
    const prisma = {
      inspection: {
        groupBy: jest.fn().mockResolvedValue([]),
        count: jest.fn().mockResolvedValue(0),
        findMany: jest.fn().mockResolvedValue([]),
      },
      inspectionMedia: { count: jest.fn().mockResolvedValue(0) },
    };
    const service = new TechnicianService(prisma as never, {} as never, {} as never, mediaProcessingDouble());

    await service.dashboard(technician);
    const [queueRequest] = prisma.inspection.findMany.mock.calls[0];
    expect(queueRequest.select.propertywareBuilding.select).toMatchObject({
      latitude: true,
      longitude: true,
      geofence: { select: { latitude: true, longitude: true } },
    });

    const building = { id: 'b', name: 'Demo', addressLine1: '123 Demo Street', city: 'Houston', state: 'TX', postalCode: '77002' };
    const summary = (place: object) =>
      (service as never as { mapPropertySummary(property: object): { latitude: unknown; longitude: unknown } })
        .mapPropertySummary({ ...building, ...place });
    // Prisma hands a Decimal over; the phone reads numbers.
    const decimal = (value: string) => new Prisma.Decimal(value);
    const lookedUp = { latitude: decimal('29.760400'), longitude: decimal('-95.369800') };
    expect(summary({ ...lookedUp, geofence: null })).toMatchObject({ latitude: 29.7604, longitude: -95.3698 });
    expect(summary({ latitude: null, longitude: null, geofence: null })).toMatchObject({ latitude: null, longitude: null });
    // A circle with only its radii changed says nothing about where the property is.
    expect(summary({ ...lookedUp, geofence: { latitude: null, longitude: null } }))
      .toMatchObject({ latitude: 29.7604, longitude: -95.3698 });

    // The office's position (2026-12-28): the only one a new address no lookup knows has, and the one that
    // wins where there are both. Sent in the two fields the phone already reads, and no other.
    const byHand = { latitude: decimal('29.812300'), longitude: decimal('-95.401200') };
    expect(summary({ latitude: null, longitude: null, geofence: byHand })).toMatchObject({ latitude: 29.8123, longitude: -95.4012 });
    expect(summary({ ...lookedUp, geofence: byHand })).toEqual({
      id: 'b',
      address: '123 Demo Street',
      cityStateZip: 'Houston, TX, 77002',
      imageTone: 'navy',
      latitude: 29.8123,
      longitude: -95.4012,
    });
  });

  it('opens one job with the same position the list gave it', async () => {
    const prisma = { inspection: { findFirst: jest.fn().mockResolvedValue(null) } };
    const service = new TechnicianService(prisma as never, {} as never, {} as never, mediaProcessingDouble());
    await expect(service.inspectionContext(technician, 'inspection-1')).rejects.toMatchObject({ status: 404 });
    expect(prisma.inspection.findFirst.mock.calls[0][0].select.propertywareBuilding.select).toMatchObject({
      latitude: true,
      longitude: true,
      geofence: { select: { latitude: true, longitude: true } },
    });
  });

  // The office, 2026-12-21: "we deffirentiate instructions with details".
  it("sends a work order's number and the maintenance app's description, read once, and nothing for another kind of visit", async () => {
    const prisma = {
      workOrderImport: {
        findFirst: jest.fn().mockResolvedValue({ workOrderNumber: 45050, payload: { work_order: { description: ' The tap drips. ' } } }),
      },
      visitClockEvent: { findMany: jest.fn().mockResolvedValue([]) },
    };
    const service = new TechnicianService(prisma as never, {} as never, {} as never, mediaProcessingDouble());
    const workOrderOf = (record: object) =>
      (service as never as { workOrderOf(organizationId: string, record: object): Promise<unknown> }).workOrderOf(
        technician.organizationId,
        record,
      );

    await expect(workOrderOf({ id: 'inspection-1', inspectionType: 'MAINTENANCE' })).resolves.toEqual({
      workOrder: { number: 45050, description: 'The tap drips.' },
      pauses: [],
    });
    expect(prisma.workOrderImport.findFirst).toHaveBeenCalledTimes(1);
    expect(prisma.workOrderImport.findFirst.mock.calls[0][0].where).toEqual({
      organizationId: technician.organizationId,
      inspectionId: 'inspection-1',
      status: 'PROCESSED',
    });

    await expect(workOrderOf({ id: 'inspection-2', inspectionType: 'MOVE_OUT' })).resolves.toEqual({});
    expect(prisma.workOrderImport.findFirst).toHaveBeenCalledTimes(1);

    prisma.workOrderImport.findFirst.mockResolvedValueOnce(null);
    await expect(workOrderOf({ id: 'inspection-3', inspectionType: 'PEST_CONTROL' })).resolves.toEqual({ workOrder: null, pauses: [] });
  });

  it('returns an empty first-time workspace and scopes inspection reads to current assignments', async () => {
    const prisma = {
      inspection: {
        findMany: jest.fn().mockResolvedValue([]),
        count: jest.fn().mockResolvedValue(0),
      },
    };
    const service = new TechnicianService(
      prisma as never,
      {} as never,
      {} as never,
      mediaProcessingDouble(),
    );

    await expect(service.inspections(technician)).resolves.toEqual(
      expect.objectContaining({ items: [], total: 0 }),
    );
    expect(prisma.inspection.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          organizationId: technician.organizationId,
          assignments: {
            some: { technicianId: technician.id, isCurrent: true },
          },
        }),
      }),
    );
  });

  it('treats an unassigned inspection as missing', async () => {
    const prisma = {
      inspection: { findFirst: jest.fn().mockResolvedValue(null) },
    };
    const service = new TechnicianService(
      prisma as never,
      {} as never,
      {} as never,
      mediaProcessingDouble(),
    );

    await expect(service.inspection(technician, 'inspection-other')).rejects.toMatchObject({
      status: 404,
      code: 'ASSIGNED_INSPECTION_NOT_FOUND',
    });
    expect(prisma.inspection.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: 'inspection-other',
          assignments: {
            some: { technicianId: technician.id, isCurrent: true },
          },
        }),
      }),
    );
  });

  it('returns the assigned inspection screen context from one scoped read', async () => {
    const scheduledAt = new Date('2026-07-21T10:00:00.000Z');
    const prisma = {
      inspection: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'inspection-1',
          inspectionType: 'MOVE_OUT',
          scheduledAt,
          status: InspectionStatus.SCHEDULED,
          priority: 'STANDARD',
          internalNotes: null,
          propertywareBuilding: {
            id: 'building-1',
            externalId: 'external-building',
            externalPortfolioId: 'external-portfolio',
            name: 'Building',
            addressLine1: '1 Main St',
            city: 'Austin',
            state: 'TX',
            postalCode: '78701',
            units: [{ bedrooms: 2, bathrooms: 1 }],
          },
          areas: [],
          _count: { findings: 0 },
        }),
      },
    };
    const service = new TechnicianService(
      prisma as never,
      {} as never,
      {} as never,
      mediaProcessingDouble(),
    );

    await expect(service.inspectionContext(technician, 'inspection-1')).resolves.toMatchObject({
      inspection: { id: 'inspection-1', roomIds: [] },
      property: { id: 'building-1', bedrooms: 2, bathrooms: 1 },
      rooms: [],
      pendingReviewCount: 0,
    });
    expect(prisma.inspection.findFirst).toHaveBeenCalledTimes(1);
    expect(prisma.inspection.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: 'inspection-1',
          organizationId: technician.organizationId,
          assignments: { some: { technicianId: technician.id, isCurrent: true } },
        }),
        select: expect.objectContaining({ _count: expect.any(Object), areas: expect.any(Object) }),
      }),
    );
  });

  it('paginates findings and applies review status in the database query', async () => {
    const finding = {
      id: 'finding-1',
      inspectionId: 'inspection-1',
      propertyAreaId: 'area-1',
      title: 'Wall damage',
      category: 'DAMAGE',
      severity: 'MODERATE',
      comparisonResult: 'WORSENED',
      confidence: 0.8,
      videoTimestampStart: null,
      videoTimestampEnd: null,
      baselineCondition: null,
      description: 'A new mark is visible.',
      recommendedReview: true,
      reviewStatus: 'PENDING_REVIEW',
      propertyArea: { name: 'Living Room' },
      reviews: [],
    };
    const prisma = {
      inspection: { findFirst: jest.fn().mockResolvedValue({ id: 'inspection-1' }) },
      inspectionFinding: {
        findMany: jest.fn().mockResolvedValue([finding]),
        count: jest.fn().mockResolvedValue(26),
      },
    };
    const service = new TechnicianService(
      prisma as never,
      {} as never,
      {} as never,
      mediaProcessingDouble(),
    );

    await expect(
      service.findings(technician, 'inspection-1', {
        page: 2,
        pageSize: 25,
        reviewStatus: 'PENDING_REVIEW',
      }),
    ).resolves.toMatchObject({ page: 2, pageSize: 25, total: 26, totalPages: 2 });
    expect(prisma.inspectionFinding.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { inspectionId: 'inspection-1', reviewStatus: 'PENDING_REVIEW' },
        skip: 25,
        take: 25,
        select: expect.objectContaining({ propertyArea: { select: { name: true } } }),
      }),
    );
  });

  it('does not allow a room to complete without confirmed uploaded video', async () => {
    const prisma = {
      inspectionArea: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'room-1',
          inspectionId: 'inspection-1',
          propertyAreaId: 'area-1',
          completionStatus: 'PENDING',
          // The type decides which evidence is accepted, so the fixture has to
          // carry it. `technicianRoomSelect` always selects it; this row simply
          // predated the rule.
          inspection: { inspectionType: 'MOVE_OUT' },
          propertyArea: { baselineConditions: [] },
          media: [],
        }),
        update: jest.fn(),
      },
      // Every recording of the area, read before refusing: none.
      inspectionMedia: { findMany: jest.fn().mockResolvedValue([]), update: jest.fn() },
    };
    const service = new TechnicianService(
      prisma as never,
      {} as never,
      {} as never,
      mediaProcessingDouble(),
    );

    await expect(service.completeRoom(technician, 'room-1')).rejects.toMatchObject({
      status: 409,
      code: 'ROOM_VIDEO_REQUIRED',
    });
    expect(prisma.inspectionArea.update).not.toHaveBeenCalled();
  });

  it('tells the technician’s other devices when a room is completed', async () => {
    // The socket room is keyed per technician, not per device, so publishing
    // here is what makes a second signed-in device converge. Before this the
    // only publisher in the codebase was admin assignment, and a technician
    // working on two devices saw none of their own activity cross over until
    // the sixty-second poll.
    const room = {
      id: 'room-1',
      inspectionId: 'inspection-1',
      propertyAreaId: 'area-1',
      completionStatus: 'PENDING',
      propertyArea: { baselineConditions: [], floor: { name: 'Ground' }, media: [] },
      inspection: { inspectionType: 'MOVE_OUT', baselineInspectionId: null },
      media: [{ uploadStatus: 'UPLOADED', processingStatus: 'READY' }],
    };
    const prisma = {
      inspectionArea: {
        findFirst: jest.fn().mockResolvedValue(room),
        update: jest.fn().mockResolvedValue({ ...room, completionStatus: 'COMPLETED' }),
      },
    };
    const events = { publish: jest.fn() };
    const service = new TechnicianService(
      prisma as never,
      {} as never,
      {} as never,
      mediaProcessingDouble(),
      events as never,
    );

    await service.completeRoom(technician, 'room-1');

    // SYNCED, so the other devices refresh -- and not UPDATED, which is the
    // office's "an area was added" and notifies the phone that made the change.
    expect(events.publish).toHaveBeenCalledWith(technician.id, 'inspection-1', 'SYNCED');
    expect(events.publish).not.toHaveBeenCalledWith(technician.id, 'inspection-1', 'UPDATED');
  });

  it('does not fail a committed write when realtime is unavailable', async () => {
    // The gateway is optional and best-effort. A socket fault must never turn a
    // room the technician has already completed into an error.
    const room = {
      id: 'room-1',
      inspectionId: 'inspection-1',
      propertyAreaId: 'area-1',
      completionStatus: 'PENDING',
      propertyArea: { baselineConditions: [], floor: { name: 'Ground' }, media: [] },
      inspection: { inspectionType: 'MOVE_OUT', baselineInspectionId: null },
      media: [{ uploadStatus: 'UPLOADED', processingStatus: 'READY' }],
    };
    const prisma = {
      inspectionArea: {
        findFirst: jest.fn().mockResolvedValue(room),
        update: jest.fn().mockResolvedValue({ ...room, completionStatus: 'COMPLETED' }),
      },
    };
    const events = {
      publish: jest.fn(() => {
        throw new Error('socket gone');
      }),
    };
    const service = new TechnicianService(
      prisma as never,
      {} as never,
      {} as never,
      mediaProcessingDouble(),
      events as never,
    );

    await expect(service.completeRoom(technician, 'room-1')).resolves.toBeDefined();
  });

  it('maps only active assignment statuses into the technician contract', async () => {
    const scheduledAt = new Date('2026-07-21T10:00:00.000Z');
    const prisma = {
      inspection: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'inspection-1',
            inspectionType: 'MOVE_OUT',
            scheduledAt,
            status: InspectionStatus.SCHEDULED,
            priority: 'STANDARD',
            internalNotes: null,
            propertywareBuilding: {
              id: 'building-1',
              name: 'Building',
              addressLine1: '1 Main St',
              city: 'Austin',
              state: 'TX',
              postalCode: '78701',
            },
            areas: [],
          },
        ]),
        count: jest.fn().mockResolvedValue(1),
      },
    };
    const service = new TechnicianService(
      prisma as never,
      {} as never,
      {} as never,
      mediaProcessingDouble(),
    );

    await expect(service.inspections(technician)).resolves.toEqual(
      expect.objectContaining({
        items: [
          expect.objectContaining({
            id: 'inspection-1',
            propertyId: 'building-1',
            assignedUserId: technician.id,
            status: 'SCHEDULED',
            scheduledAt: scheduledAt.toISOString(),
          }),
        ],
      }),
    );
  });

  it('returns only the latest approved plan for an assigned property', async () => {
    const createdAt = new Date('2026-07-21T10:00:00.000Z');
    const prisma = {
      propertywareBuilding: { findFirst: jest.fn().mockResolvedValue({ id: 'building-1' }) },
      propertyFloorPlan: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'plan-1',
          fileName: 'approved.png',
          mimeType: 'image/png',
          sizeBytes: 100,
          status: 'APPROVED',
          createdAt,
        }),
      },
    };
    const service = new TechnicianService(
      prisma as never,
      {} as never,
      {} as never,
      mediaProcessingDouble(),
    );

    await expect(service.floorPlan(technician, 'building-1')).resolves.toEqual({
      id: 'plan-1',
      fileName: 'approved.png',
      mimeType: 'image/png',
      sizeBytes: 100,
      status: 'APPROVED',
      createdAt: createdAt.toISOString(),
      contentPath: '/api/v1/technician/floor-plans/plan-1/content',
    });
    expect(prisma.propertyFloorPlan.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { propertyId: 'building-1', status: 'APPROVED' } }),
    );
  });

  it('stores a room video once, replaces earlier recordings, and completes the room after upload confirmation', async () => {
    const createdAt = new Date('2026-07-22T12:00:00.000Z');
    const created = {
      id: 'media-2',
      inspectionId: 'inspection-1',
      inspectionAreaId: 'area-1',
      durationSeconds: 42,
      uploadStatus: 'UPLOADED',
      processingStatus: 'PENDING',
      createdAt,
    };
    const tx = {
      inspectionMedia: {
        deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
        create: jest.fn().mockResolvedValue(created),
      },
      inspectionArea: { update: jest.fn().mockResolvedValue({}) },
    };
    const prisma = {
      inspectionArea: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'area-1',
          inspectionId: 'inspection-1',
          completionStatus: 'PENDING',
          inspection: {
            organizationId: technician.organizationId,
            propertyId: null,
            propertywareBuilding: { addressLine1: '1 Main St' },
          },
          propertyArea: { name: 'Living Room' },
          media: [
            // Pre-migration row: storageKey was backfilled from providerMediaId.
            {
              id: 'media-1',
              providerMediaId: 'local-old-key',
              storageKey: 'local-old-key',
              recordingType: 'PRIMARY_AREA',
            },
          ],
        }),
      },
      $transaction: jest.fn(async (run: (transaction: typeof tx) => Promise<unknown>) => run(tx)),
    };
    const storage = {
      putFromFile: jest.fn().mockResolvedValue(undefined),
      providerName: () => 'local',
      delete: jest.fn().mockResolvedValue(undefined),
    };
    const service = new TechnicianService(
      prisma as never,
      {} as never,
      storage as never,
      mediaProcessingDouble(),
    );

    await expect(
      service.uploadRoomMedia(
        technician,
        'area-1',
        { idempotencyKey: 'local-media-abc12345', durationSeconds: 42 },
        { path: 'C:/tmp/upload.mp4', mimetype: 'video/mp4', size: 100, originalname: 'v.mp4' },
      ),
    ).resolves.toMatchObject({
      id: 'media-2',
      roomId: 'area-1',
      roomName: 'Living Room',
      status: 'COMPLETED',
      progress: 1,
    });
    // The object key is tenant-scoped and independent of providerMediaId, so the
    // storage backend can change without rewriting media identity.
    expect(storage.putFromFile).toHaveBeenCalledWith(
      expect.stringMatching(
        new RegExp(`^${technician.organizationId}/inspection-1/area-1/videos/[0-9a-f-]{36}\\.mp4$`),
      ),
      'C:/tmp/upload.mp4',
      'video/mp4',
    );
    expect(tx.inspectionMedia.deleteMany).toHaveBeenCalledWith({
      where: { inspectionAreaId: 'area-1', recordingType: 'PRIMARY_AREA' },
    });
    expect(tx.inspectionArea.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          completionStatus: 'COMPLETED',
          completedAt: expect.any(Date),
        }),
      }),
    );
    expect(storage.delete).toHaveBeenCalledWith('local-old-key');
  });

  it('returns the stored media unchanged when the same idempotency key is re-sent', async () => {
    const record = {
      id: 'media-1',
      inspectionId: 'inspection-1',
      inspectionAreaId: 'area-1',
      durationSeconds: 42,
      uploadStatus: 'UPLOADED',
      processingStatus: 'PENDING',
      createdAt: new Date(),
    };
    const prisma = {
      inspectionArea: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'area-1',
          inspectionId: 'inspection-1',
          completionStatus: 'RECORDED',
          inspection: {
            organizationId: technician.organizationId,
            propertyId: null,
            propertywareBuilding: null,
          },
          propertyArea: { name: 'Living Room' },
          media: [{ id: 'media-1', providerMediaId: 'local-local-media-abc12345' }],
        }),
      },
      inspectionMedia: { findUniqueOrThrow: jest.fn().mockResolvedValue(record) },
      $transaction: jest.fn(),
    };
    const storage = { putFromFile: jest.fn(), delete: jest.fn(), providerName: () => 'local' };
    const service = new TechnicianService(
      prisma as never,
      {} as never,
      storage as never,
      mediaProcessingDouble(),
    );

    await expect(
      service.uploadRoomMedia(
        technician,
        'area-1',
        { idempotencyKey: 'local-media-abc12345', durationSeconds: 42 },
        { path: 'C:/tmp/upload.mp4', mimetype: 'video/mp4', size: 100, originalname: 'v.mp4' },
      ),
    ).resolves.toMatchObject({ id: 'media-1', status: 'COMPLETED' });
    expect(storage.putFromFile).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('rejects new videos for completed rooms and non-video uploads', async () => {
    const prisma = {
      inspectionArea: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'area-1',
          inspectionId: 'inspection-1',
          completionStatus: 'COMPLETED',
          inspection: {
            organizationId: technician.organizationId,
            propertyId: null,
            propertywareBuilding: null,
          },
          propertyArea: { name: 'Living Room' },
          media: [],
        }),
      },
    };
    const storage = { putFromFile: jest.fn(), delete: jest.fn(), providerName: () => 'local' };
    const service = new TechnicianService(
      prisma as never,
      {} as never,
      storage as never,
      mediaProcessingDouble(),
    );

    await expect(
      service.uploadRoomMedia(
        technician,
        'area-1',
        { idempotencyKey: 'local-media-abc12345', durationSeconds: 42 },
        { path: 'C:/tmp/upload.mp4', mimetype: 'video/mp4', size: 100, originalname: 'v.mp4' },
      ),
    ).rejects.toMatchObject({ status: 409, code: 'ROOM_ALREADY_COMPLETED' });
    await expect(
      service.uploadRoomMedia(
        technician,
        'area-1',
        { idempotencyKey: 'local-media-abc12345', durationSeconds: 42 },
        {
          path: 'C:/tmp/upload.pdf',
          mimetype: 'application/pdf',
          size: 100,
          originalname: 'a.pdf',
        },
      ),
    ).rejects.toMatchObject({ status: 415, code: 'ROOM_VIDEO_TYPE_UNSUPPORTED' });
    expect(storage.putFromFile).not.toHaveBeenCalled();
  });

  it('stores an additional labeled video without replacing the primary or completing the room', async () => {
    const createdAt = new Date('2026-07-25T12:00:00.000Z');
    const created = {
      id: 'media-extra-1',
      inspectionId: 'inspection-1',
      inspectionAreaId: 'area-1',
      durationSeconds: 20,
      uploadStatus: 'UPLOADED',
      processingStatus: 'PENDING',
      recordingType: 'ADDITIONAL_ISSUE',
      label: 'Water stain under sink',
      createdAt,
    };
    const prisma = {
      inspectionArea: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'area-1',
          inspectionId: 'inspection-1',
          propertyAreaId: 'parea-1',
          inspection: {
            organizationId: technician.organizationId,
            propertyId: null,
            propertywareBuilding: { addressLine1: '1 Main St' },
          },
          propertyArea: { name: 'Kitchen' },
        }),
        update: jest.fn(),
      },
      inspectionMedia: {
        findUnique: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue(created),
      },
    };
    const storage = {
      putFromFile: jest.fn().mockResolvedValue(undefined),
      providerName: () => 'local',
      delete: jest.fn().mockResolvedValue(undefined),
    };
    const service = new TechnicianService(
      prisma as never,
      {} as never,
      storage as never,
      mediaProcessingDouble(),
    );

    await expect(
      service.uploadAdditionalVideo(
        technician,
        'area-1',
        {
          idempotencyKey: 'extra-video-abc12345',
          durationSeconds: 20,
          label: 'Water stain under sink',
          category: 'PLUMBING',
        },
        { path: 'C:/tmp/extra.mp4', mimetype: 'video/mp4', size: 100, originalname: 'e.mp4' },
      ),
    ).resolves.toMatchObject({
      id: 'media-extra-1',
      roomId: 'area-1',
      recordingType: 'ADDITIONAL_ISSUE',
      label: 'Water stain under sink',
      status: 'COMPLETED',
    });
    expect(prisma.inspectionMedia.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          recordingType: 'ADDITIONAL_ISSUE',
          label: 'Water stain under sink',
          category: 'PLUMBING',
        }),
      }),
    );
    // The primary walkthrough invariant is untouched: no room completion.
    expect(prisma.inspectionArea.update).not.toHaveBeenCalled();
  });

  it('rejects an additional video whose related finding is not in the area', async () => {
    const prisma = {
      inspectionArea: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'area-1',
          inspectionId: 'inspection-1',
          propertyAreaId: 'parea-1',
          inspection: {
            organizationId: technician.organizationId,
            propertyId: null,
            propertywareBuilding: null,
          },
          propertyArea: { name: 'Kitchen' },
        }),
      },
      inspectionMedia: { findUnique: jest.fn().mockResolvedValue(null), create: jest.fn() },
      inspectionFinding: { findFirst: jest.fn().mockResolvedValue(null) },
    };
    const storage = { putFromFile: jest.fn(), delete: jest.fn(), providerName: () => 'local' };
    const service = new TechnicianService(
      prisma as never,
      {} as never,
      storage as never,
      mediaProcessingDouble(),
    );

    await expect(
      service.uploadAdditionalVideo(
        technician,
        'area-1',
        {
          idempotencyKey: 'extra-video-abc12345',
          durationSeconds: 20,
          label: 'Damage clip',
          relatedFindingId: '00000000-0000-0000-0000-000000000000',
        },
        { path: 'C:/tmp/extra.mp4', mimetype: 'video/mp4', size: 100, originalname: 'e.mp4' },
      ),
    ).rejects.toMatchObject({ status: 422, code: 'FINDING_NOT_IN_AREA' });
    expect(storage.putFromFile).not.toHaveBeenCalled();
    expect(prisma.inspectionMedia.create).not.toHaveBeenCalled();
  });

  it('does not read plan bytes when the technician has no current property assignment', async () => {
    const prisma = {
      propertyFloorPlan: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'plan-1',
          propertyId: 'building-other',
          storageKey: 'private/plan.png',
          fileName: 'plan.png',
          mimeType: 'image/png',
        }),
      },
      propertywareBuilding: { findFirst: jest.fn().mockResolvedValue(null) },
    };
    const storage = { get: jest.fn() };
    const service = new TechnicianService(
      prisma as never,
      storage as never,
      {} as never,
      mediaProcessingDouble(),
    );

    await expect(service.floorPlanContent(technician, 'plan-1')).rejects.toMatchObject({
      status: 404,
      code: 'ASSIGNED_PROPERTY_NOT_FOUND',
    });
    expect(storage.get).not.toHaveBeenCalled();
  });
});

/**
 * The handset's list chips are groups of statuses, not single ones — "Submitted"
 * alone is seven. Before this, `status` accepted one value out of five, so the
 * app could not express a chip server-side and filtered a fixed 25-record page
 * on-device instead. Oldest-first ordering meant that page was the technician's
 * history, and the chips they work from came back empty.
 */
describe('technician inspection list filtering', () => {
  function serviceWith() {
    const prisma = {
      inspection: {
        findMany: jest.fn().mockResolvedValue([]),
        count: jest.fn().mockResolvedValue(0),
      },
    };
    return {
      prisma,
      service: new TechnicianService(
        prisma as never,
        {} as never,
        {} as never,
        mediaProcessingDouble(),
      ),
    };
  }
  const whereOf = (prisma: { inspection: { findMany: jest.Mock } }) =>
    prisma.inspection.findMany.mock.calls[0]![0].where;

  it('filters on every status a chip asks for, not just the first', async () => {
    const { prisma, service } = serviceWith();
    const submitted = [
      InspectionStatus.TECHNICIAN_SUBMITTED,
      InspectionStatus.PROCESSING,
      InspectionStatus.REVIEW_REQUIRED,
      InspectionStatus.UNDER_REVIEW,
      InspectionStatus.TBD,
      InspectionStatus.FOLLOW_UP_REQUIRED,
      InspectionStatus.COMPLETED,
    ];

    await service.inspections(technician, { page: 1, pageSize: 25, status: submitted });

    expect(whereOf(prisma).status).toEqual({ in: submitted });
    // The count has to see the same predicate, or "N total" describes a
    // different set than the rows underneath it.
    expect(prisma.inspection.count.mock.calls[0]![0].where.status).toEqual({ in: submitted });
  });

  it('still hides cancelled work when no status is requested', async () => {
    const { prisma, service } = serviceWith();

    await service.inspections(technician, { page: 1, pageSize: 25 });

    expect(whereOf(prisma).status).toEqual({ not: InspectionStatus.CANCELLED });
  });

  it('pages rather than truncating, so page two is not page one', async () => {
    const { prisma, service } = serviceWith();

    await service.inspections(technician, { page: 3, pageSize: 25 });

    expect(prisma.inspection.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ skip: 50, take: 25 }),
    );
  });
});

describe('technician list query validation', () => {
  const parse = (query: Record<string, unknown>) =>
    plainToInstance(TechnicianInspectionListQueryDto, query, {
      enableImplicitConversion: false,
    });

  it('accepts a comma-separated status list and a repeated parameter alike', async () => {
    for (const value of ['SCHEDULED,IN_PROGRESS', ['SCHEDULED', 'IN_PROGRESS']]) {
      const dto = parse({ status: value });
      await expect(validate(dto)).resolves.toEqual([]);
      expect(dto.status).toEqual(['SCHEDULED', 'IN_PROGRESS']);
    }
  });

  it('refuses CANCELLED, which the unfiltered list never shows', async () => {
    // Otherwise a filter becomes a way around the visibility rule: the list is
    // scoped to `not: CANCELLED`, and an explicit `in: [CANCELLED]` would
    // return work the same endpoint hides by default.
    const errors = await validate(parse({ status: 'CANCELLED' }));
    expect(errors).not.toEqual([]);
  });

  it('rejects a status it has never heard of instead of matching nothing', async () => {
    const errors = await validate(parse({ status: 'SCHEDULED,NOT_A_STATUS' }));
    expect(errors).not.toEqual([]);
  });
});
