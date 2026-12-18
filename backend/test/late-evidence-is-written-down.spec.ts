import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { UserRole } from '@texasrenters/shared';

import type { AuthenticatedUser } from '../src/common/auth';
import { TechnicianService } from '../src/technician/technician.service';

/**
 * Evidence that reaches an inspection after the office finalized it, and a
 * photograph a technician deletes (the project review, 2026-12-18).
 *
 * A photograph or an extra video still queued on the phone when the office
 * finalized is evidence of that visit and is never refused -- but it joined a
 * closed, possibly shared report with nothing saying so. And a technician's
 * deletion removed the row and the file with no record of either. Both are
 * now on the inspection's Recent activity. Everything invented.
 */

const technician: AuthenticatedUser = {
  id: '10000000-0000-4000-8000-000000000004',
  authUserId: 'auth-tech',
  organizationId: '10000000-0000-4000-8000-000000000001',
  displayName: 'Taylor Technician',
  roles: [UserRole.INSPECTION_TECHNICIAN],
  permissions: [],
  mustChangePassword: false,
  principalType: 'USER',
};
const FINALIZED = new Date('2026-12-01T18:00:00.000Z');

const file = (name: string, mimetype: string) => {
  const path = join(mkdtempSync(join(tmpdir(), 'late-evidence-')), name);
  writeFileSync(path, Buffer.from('bytes to fingerprint'));
  return { path, mimetype, size: 1234, originalname: name };
};

function build(finalizedAt: Date | null, overrides: Record<string, unknown> = {}) {
  const mediaStorage = {
    putFromFile: jest.fn().mockResolvedValue(undefined),
    delete: jest.fn().mockResolvedValue(undefined),
    providerName: () => 'local',
  };
  const mediaProcessing = { queue: jest.fn() };
  const prisma = {
    inspectionArea: {
      findFirst: jest.fn().mockResolvedValue({
        id: 'area-1',
        inspectionId: 'insp-1',
        propertyAreaId: 'pa-1',
        inspection: {
          inspectionType: 'MOVE_OUT',
          createdAt: new Date('2026-11-01T00:00:00.000Z'),
          finalizedAt,
          organizationId: technician.organizationId,
          propertyId: 'property-1',
          propertywareBuilding: { addressLine1: '100 Main St' },
        },
        propertyArea: { name: 'Kitchen' },
      }),
    },
    inspectionPhoto: {
      findUnique: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockResolvedValue({
        id: 'photo-1',
        inspectionAreaId: 'area-1',
        findingId: null,
        captureType: 'AREA_OVERVIEW',
        sequenceNumber: 0,
        label: null,
        notes: null,
        mimeType: 'image/jpeg',
        width: null,
        height: null,
        capturedAt: new Date('2026-11-30T16:00:00.000Z'),
        capturedBy: { displayName: 'Taylor Technician' },
      }),
    },
    inspectionMedia: {
      findUnique: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockImplementation(({ data }: { data: Record<string, unknown> }) =>
        Promise.resolve({ id: 'media-1', createdAt: new Date(), ...data }),
      ),
    },
    auditLog: { create: jest.fn().mockResolvedValue({}) },
    ...overrides,
  };
  const service = new TechnicianService(prisma as never, {} as never, mediaStorage as never, mediaProcessing as never);
  // The realtime notice is not what this is about.
  (service as unknown as { notifyInspectionChanged: () => void }).notifyInspectionChanged = () => undefined;
  return { service, prisma, mediaStorage };
}

const photo = (service: TechnicianService) =>
  service.uploadPhoto(
    technician,
    'area-1',
    { idempotencyKey: 'photo-key-1', captureType: 'AREA_OVERVIEW' as never, capturedAt: '2026-11-30T16:00:00.000Z' } as never,
    file('p.jpg', 'image/jpeg'),
  );
const video = (service: TechnicianService) =>
  service.uploadAdditionalVideo(
    technician,
    'area-1',
    { idempotencyKey: 'video-key-1', label: 'Stain under the sink', durationSeconds: 12 } as never,
    file('v.mp4', 'video/mp4'),
  );

describe('a photograph that arrives after the inspection was finalized', () => {
  it('is kept, and written on the inspection with its area and fingerprint', async () => {
    const { service, prisma } = build(FINALIZED);

    await expect(photo(service)).resolves.toMatchObject({ roomId: 'area-1' });

    // Never refused: it is evidence of the visit.
    expect(prisma.inspectionPhoto.create).toHaveBeenCalledTimes(1);
    expect(prisma.auditLog.create).toHaveBeenCalledTimes(1);
    expect(prisma.auditLog.create).toHaveBeenCalledWith({
      data: {
        organizationId: technician.organizationId,
        actorUserId: technician.id,
        action: 'PHOTO_ARRIVED_AFTER_FINALIZING',
        entityType: 'Inspection',
        entityId: 'insp-1',
        metadata: expect.objectContaining({
          inspectionAreaId: 'area-1',
          areaName: 'Kitchen',
          captureType: 'AREA_OVERVIEW',
          sha256: expect.stringMatching(/^[0-9a-f]{64}$/),
          finalizedAt: FINALIZED.toISOString(),
          afterFinalization: true,
        }),
      },
    });
  });

  it('writes nothing for a photograph of an inspection still being walked', async () => {
    const { service, prisma } = build(null);
    await photo(service);
    expect(prisma.auditLog.create).not.toHaveBeenCalled();
  });

  it('writes it once: a retry of the same upload gets the stored photograph and no second note', async () => {
    const { service, prisma } = build(FINALIZED, {
      inspectionPhoto: {
        findUnique: jest.fn().mockResolvedValue({ id: 'photo-1', inspectionAreaId: 'area-1' }),
        findUniqueOrThrow: jest.fn().mockResolvedValue({
          id: 'photo-1',
          inspectionAreaId: 'area-1',
          captureType: 'AREA_OVERVIEW',
          capturedAt: new Date('2026-11-30T16:00:00.000Z'),
          capturedBy: { displayName: 'Taylor Technician' },
        }),
        create: jest.fn(),
      },
    });

    await photo(service);
    expect(prisma.inspectionPhoto.create).not.toHaveBeenCalled();
    expect(prisma.auditLog.create).not.toHaveBeenCalled();
  });

  it('still keeps the photograph when the note cannot be written', async () => {
    const { service, prisma, mediaStorage } = build(FINALIZED, {
      auditLog: { create: jest.fn().mockRejectedValue(new Error('database is away')) },
    });
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const logged = jest.spyOn((service as unknown as { logger: { error: () => void } }).logger, 'error').mockImplementation(() => undefined);

    await expect(photo(service)).resolves.toMatchObject({ roomId: 'area-1' });
    expect(prisma.inspectionPhoto.create).toHaveBeenCalledTimes(1);
    // The file stays; the failure is said where an operator reads it.
    expect(mediaStorage.delete).not.toHaveBeenCalled();
    expect(logged).toHaveBeenCalledTimes(1);
    jest.restoreAllMocks();
  });
});

describe('an extra video that arrives after the inspection was finalized', () => {
  it('is kept, and written on the inspection with its area', async () => {
    const { service, prisma } = build(FINALIZED);

    await video(service);

    expect(prisma.inspectionMedia.create).toHaveBeenCalledTimes(1);
    expect(prisma.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: 'VIDEO_ARRIVED_AFTER_FINALIZING',
        entityType: 'Inspection',
        entityId: 'insp-1',
        actorUserId: technician.id,
        metadata: expect.objectContaining({
          inspectionMediaId: 'media-1',
          areaName: 'Kitchen',
          label: 'Stain under the sink',
          afterFinalization: true,
        }),
      }),
    });
  });

  it('writes nothing while the inspection is still being walked', async () => {
    const { service, prisma } = build(null);
    await video(service);
    expect(prisma.auditLog.create).not.toHaveBeenCalled();
  });
});

describe('a photograph a technician deletes', () => {
  function deleting(metadata: unknown = null) {
    const order: string[] = [];
    const prisma = {
      inspectionPhoto: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'photo-1',
          storageKey: 'org/insp-1/area-1/photos/photo-1.jpg',
          inspectionId: 'insp-1',
          inspectionAreaId: 'area-1',
          captureType: 'FINDING_DETAIL',
          capturedAt: new Date('2026-11-30T16:00:00.000Z'),
          sha256: 'a'.repeat(64),
          findingId: 'finding-1',
          checklistItemId: null,
          metadata,
          inspectionArea: { inspection: { status: 'IN_PROGRESS', finalizedAt: null }, propertyArea: { name: 'Kitchen' } },
        }),
        delete: jest.fn().mockResolvedValue({}),
      },
      auditLog: { create: jest.fn().mockResolvedValue({}) },
      $transaction: jest.fn(async (work: unknown[]) => {
        order.push('transaction');
        return Promise.all(work);
      }),
    };
    const mediaStorage = {
      delete: jest.fn(async () => {
        order.push('file');
      }),
    };
    const service = new TechnicianService(prisma as never, {} as never, mediaStorage as never, {} as never);
    return { service, prisma, order };
  }

  it('is written down with who, which area and the file it was', async () => {
    const { service, prisma } = deleting();

    await expect(service.deletePhoto(technician, 'photo-1')).resolves.toEqual({ deleted: true });

    expect(prisma.auditLog.create).toHaveBeenCalledWith({
      data: {
        organizationId: technician.organizationId,
        actorUserId: technician.id,
        action: 'PHOTO_DELETED_BY_TECHNICIAN',
        entityType: 'Inspection',
        entityId: 'insp-1',
        metadata: {
          inspectionPhotoId: 'photo-1',
          inspectionAreaId: 'area-1',
          areaName: 'Kitchen',
          captureType: 'FINDING_DETAIL',
          capturedAt: '2026-11-30T16:00:00.000Z',
          sha256: 'a'.repeat(64),
          findingId: 'finding-1',
          checklistItemId: null,
          captureSource: null,
        },
      },
    });
  });

  it('is deleted and recorded together, and the file goes only after', async () => {
    const { service, prisma, order } = deleting();

    await service.deletePhoto(technician, 'photo-1');

    // One transaction holding both: there is no deletion without its record.
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect((prisma.$transaction.mock.calls[0]![0] as unknown[]).length).toBe(2);
    expect(order).toEqual(['transaction', 'file']);
  });

  it('keeps the file when the deletion and its record could not be written', async () => {
    const { service, prisma, order } = deleting();
    prisma.$transaction.mockRejectedValueOnce(new Error('database is away'));

    await expect(service.deletePhoto(technician, 'photo-1')).rejects.toThrow('database is away');
    expect(order).toEqual([]);
  });

  it('says when it was a still the app cut from a recording', async () => {
    const { service, prisma } = deleting({ captureSource: 'VIDEO_FRAME_EXTRACTION' });
    await service.deletePhoto(technician, 'photo-1');
    expect(prisma.auditLog.create.mock.calls[0]![0].data.metadata.captureSource).toBe('VIDEO_FRAME_EXTRACTION');
  });
});
