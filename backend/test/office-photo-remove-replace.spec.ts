import 'reflect-metadata';

import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import { UserRole } from '@texasrenters/shared';

import { RemovePhotoDto, ReplacePhotoDto } from '../src/admin/admin.dto';
import { AdminService, OFFICE_UPLOAD_SOURCE } from '../src/admin/admin.service';
import type { AuthenticatedUser } from '../src/common/auth';
import { PresenceService } from '../src/realtime/presence.service';

/**
 * The office removes or replaces a photograph (the office, 2026-12-12: "they
 * want to be able to remove or replace evidence too"). Ids and names invented.
 */

const ORG = '40000000-0000-4000-8000-000000000001';
const JOB = '40000000-0000-4000-8000-000000000002';
const AREA = '40000000-0000-4000-8000-000000000003';
const PHOTO = '40000000-0000-4000-8000-000000000004';
const ITEM = '40000000-0000-4000-8000-000000000005';
const FINDING = '40000000-0000-4000-8000-000000000006';
const TECH = '40000000-0000-4000-8000-000000000007';
const KEY = 'office-replace-key-0001';

const office: AuthenticatedUser = {
  id: '40000000-0000-4000-8000-000000000008',
  authUserId: 'auth-office',
  organizationId: ORG,
  displayName: 'Ada Lane',
  roles: [UserRole.PROPERTY_ADMIN],
  permissions: ['inspections:manage'],
  mustChangePassword: false,
  principalType: 'USER',
};

const stored = (areaName = 'Kitchen') => ({
  id: PHOTO,
  inspectionAreaId: AREA,
  checklistItemId: ITEM,
  findingId: FINDING,
  capturedById: TECH,
  storageKey: `${ORG}/${JOB}/${AREA}/photos/${PHOTO}.jpg`,
  captureType: 'FINDING_CONTEXT',
  sequenceNumber: 3,
  label: 'Under the sink',
  notes: null,
  mimeType: 'image/jpeg',
  sizeBytes: 1234,
  sha256: 'a'.repeat(64),
  capturedAt: new Date('2026-12-10T15:00:00.000Z'),
  captureTimeSource: 'DEVICE_CLOCK',
  createdAt: new Date('2026-12-10T15:00:05.000Z'),
  inspectionArea: { propertyArea: { name: areaName } },
});

const BYTES = Buffer.from('a better photograph');
const file = (mimetype = 'image/png') => ({ originalname: 'better.png', mimetype, size: BYTES.length, buffer: BYTES });

function harness(photo: ReturnType<typeof stored> | null = stored(), servicesReport: unknown = null) {
  const tx = {
    inspection: {
      findUnique: jest.fn().mockResolvedValue({ servicesReport }),
      update: jest.fn().mockResolvedValue({}),
    },
    inspectionPhoto: {
      delete: jest.fn().mockResolvedValue({}),
      create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => ({
        id: data.id,
        inspectionId: JOB,
        inspectionAreaId: data.inspectionAreaId,
        label: data.label,
        capturedAt: new Date(),
      })),
    },
    petObservation: {
      findMany: jest.fn().mockResolvedValue([{ id: 'sighting-1', photoIds: [PHOTO, 'another-photo'] }]),
      update: jest.fn().mockResolvedValue({}),
    },
    auditLog: { create: jest.fn().mockResolvedValue({}) },
  };
  const prisma = {
    // Finalized, as the inspections the office reviews are.
    inspection: { findFirst: jest.fn().mockResolvedValue({ id: JOB, status: 'COMPLETED', finalizedAt: new Date() }) },
    inspectionPhoto: {
      findFirst: jest.fn().mockResolvedValue(photo),
      findUnique: jest.fn().mockResolvedValue(null),
    },
    $transaction: jest.fn(async (run: (client: typeof tx) => unknown) => run(tx)),
  };
  const storage = { putBytes: jest.fn().mockResolvedValue(undefined), delete: jest.fn().mockResolvedValue(undefined) };
  const service = new AdminService(prisma as never, new PresenceService(), undefined, undefined, undefined, storage as never);
  const audits = () => tx.auditLog.create.mock.calls.map(([call]) => call.data);
  return { tx, prisma, storage, service, audits };
}

describe('the office removing a photograph', () => {
  it('takes it off a finalized inspection, keeps the file, and writes who, why and the whole photograph to the history', async () => {
    const { tx, prisma, storage, service, audits } = harness();

    const answer = await service.removePhoto(office, JOB, PHOTO, { reason: '  Wrong property.  ' });

    expect(answer).toEqual({ removed: true, photoId: PHOTO });
    // Looked for inside this inspection and this organization, never by id alone.
    expect(prisma.inspectionPhoto.findFirst.mock.calls[0]![0].where).toEqual({
      id: PHOTO,
      inspectionId: JOB,
      organizationId: ORG,
    });
    expect(tx.inspectionPhoto.delete).toHaveBeenCalledWith({ where: { id: PHOTO } });
    // The file stays: evidence is never destroyed from the console.
    expect(storage.delete).not.toHaveBeenCalled();
    expect(audits()).toEqual([
      expect.objectContaining({
        organizationId: ORG,
        actorUserId: office.id,
        action: 'INSPECTION_PHOTO_REMOVED_BY_OFFICE',
        entityId: JOB,
        metadata: {
          photoId: PHOTO,
          reason: 'Wrong property.',
          replacedByPhotoId: null,
          fileKept: true,
          photo: expect.objectContaining({
            storageKey: stored().storageKey,
            sha256: 'a'.repeat(64),
            capturedById: TECH,
            checklistItemId: ITEM,
            findingId: FINDING,
            label: 'Under the sink',
            capturedAt: '2026-12-10T15:00:00.000Z',
          }),
        },
      }),
    ]);
  });

  it('stops a pet sighting pointing at the photograph', async () => {
    const { tx, service } = harness();

    await service.removePhoto(office, JOB, PHOTO, { reason: 'Blurred.' });

    expect(tx.petObservation.update).toHaveBeenCalledWith({
      where: { id: 'sighting-1' },
      data: { photoIds: ['another-photo'] },
    });
  });

  it('refuses a photograph that is not this inspection’s, and the removal of one that answers a job’s service checklist', async () => {
    const missing = harness(null);
    await expect(missing.service.removePhoto(office, JOB, PHOTO, { reason: 'Blurred.' })).rejects.toMatchObject({
      code: 'PHOTO_NOT_FOUND',
    });

    const service = harness(stored('AC filters'));
    await expect(service.service.removePhoto(office, JOB, PHOTO, { reason: 'Blurred.' })).rejects.toMatchObject({
      code: 'SERVICE_PHOTO_NOT_REMOVABLE',
    });

    for (const { tx, storage } of [missing, service]) {
      expect(tx.inspectionPhoto.delete).not.toHaveBeenCalled();
      expect(tx.auditLog.create).not.toHaveBeenCalled();
      expect(storage.putBytes).not.toHaveBeenCalled();
    }
  });
});

describe('the office replacing a photograph', () => {
  it('puts the new one exactly where the old one was, as the office’s own, and removes the old one in the same write', async () => {
    const { tx, prisma, storage, service, audits } = harness();

    await service.replacePhoto(office, JOB, PHOTO, { reason: 'Blurred.', idempotencyKey: KEY }, file());

    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    const data = tx.inspectionPhoto.create.mock.calls[0]![0].data;
    expect(data).toMatchObject({
      inspectionId: JOB,
      inspectionAreaId: AREA,
      checklistItemId: ITEM,
      findingId: FINDING,
      captureType: 'FINDING_CONTEXT',
      sequenceNumber: 3,
      label: 'Under the sink',
      capturedById: office.id,
      captureTimeSource: 'SERVER_RECEIPT',
      mimeType: 'image/png',
      idempotencyKey: KEY,
      metadata: { captureSource: OFFICE_UPLOAD_SOURCE, originalName: 'better.png', replacesPhotoId: PHOTO },
    });
    expect(data.storageKey).toBe(`${ORG}/${JOB}/${AREA}/photos/${data.id}.png`);
    expect(storage.putBytes).toHaveBeenCalledWith(data.storageKey, BYTES, 'image/png');
    expect(tx.inspectionPhoto.delete).toHaveBeenCalledWith({ where: { id: PHOTO } });
    // The old file stays; only a failed write removes a file, and then the new one.
    expect(storage.delete).not.toHaveBeenCalled();
    expect(audits().map((line) => [line.action, line.metadata.photoId])).toEqual([
      ['INSPECTION_PHOTO_ADDED_BY_OFFICE', data.id],
      ['INSPECTION_PHOTO_REMOVED_BY_OFFICE', PHOTO],
    ]);
    expect(audits()[0].metadata.replacesPhotoId).toBe(PHOTO);
    expect(audits()[1].metadata).toMatchObject({ reason: 'Blurred.', replacedByPhotoId: data.id, fileKept: true });
  });

  it('leaves the old photograph in place and drops the new file when the write fails', async () => {
    const { tx, storage, service } = harness();
    tx.inspectionPhoto.delete.mockRejectedValue(new Error('database unavailable'));

    await expect(
      service.replacePhoto(office, JOB, PHOTO, { reason: 'Blurred.', idempotencyKey: KEY }, file()),
    ).rejects.toThrow('database unavailable');
    expect(storage.delete).toHaveBeenCalledTimes(1);
    expect(storage.delete).toHaveBeenCalledWith(storage.putBytes.mock.calls[0]![0]);
  });

  it('answers a retry with the replacement already kept, after the old photograph is gone', async () => {
    const { tx, prisma, storage, service } = harness(null);
    prisma.inspectionPhoto.findUnique.mockResolvedValue({ id: 'replacement', inspectionId: JOB, inspectionAreaId: AREA });

    const again = await service.replacePhoto(office, JOB, PHOTO, { reason: 'Blurred.', idempotencyKey: KEY }, file());

    expect(again).toMatchObject({ id: 'replacement' });
    expect(storage.putBytes).not.toHaveBeenCalled();
    expect(tx.inspectionPhoto.create).not.toHaveBeenCalled();
  });

  it('refuses what is not a photograph before touching anything', async () => {
    const { prisma, storage, service } = harness();

    await expect(
      service.replacePhoto(office, JOB, PHOTO, { reason: 'Blurred.', idempotencyKey: KEY }),
    ).rejects.toMatchObject({ code: 'PHOTO_FILE_REQUIRED' });
    await expect(
      service.replacePhoto(office, JOB, PHOTO, { reason: 'Blurred.', idempotencyKey: KEY }, file('application/pdf')),
    ).rejects.toMatchObject({ code: 'PHOTO_TYPE_UNSUPPORTED' });
    expect(prisma.inspectionPhoto.findFirst).not.toHaveBeenCalled();
    expect(storage.putBytes).not.toHaveBeenCalled();
  });
});

describe('remove and replace payloads', () => {
  it('need a reason, and a replacement needs its key', async () => {
    const remove = (body: object) => validate(plainToInstance(RemovePhotoDto, body));
    const replace = (body: object) => validate(plainToInstance(ReplacePhotoDto, body));

    expect(await remove({ reason: 'Blurred.' })).toHaveLength(0);
    expect(await remove({})).not.toHaveLength(0);
    expect(await remove({ reason: 'no' })).not.toHaveLength(0);
    expect(await remove({ reason: 'x'.repeat(501) })).not.toHaveLength(0);
    expect(await replace({ reason: 'Blurred.', idempotencyKey: KEY })).toHaveLength(0);
    expect(await replace({ reason: 'Blurred.' })).not.toHaveLength(0);
    expect(await replace({ idempotencyKey: KEY })).not.toHaveLength(0);
  });
});

describe('the office replacing a service checklist photograph', () => {
  it('replaces it, and moves the answers that named it onto the new one in the same write (2026-12-15)', async () => {
    const report = {
      services: {
        filterChange: { done: true, reason: null, reschedule: false },
        pestControl: { done: true, reason: null, reschedule: false, photoKey: 'old-key-0001', photoId: PHOTO },
      },
      filters: [
        { size: '20x25x1', location: 'Hallway', slot: 1, changed: true, reason: null, photoId: PHOTO, photoKey: 'old-key-0001', booked: true },
        { size: '16x20x1', location: 'Bedroom', slot: 1, changed: true, reason: null, photoId: 'another-photo', photoKey: 'other-key', booked: true },
      ],
      filtersInstalled: [],
      notes: null,
    };
    const { tx, prisma, service, audits } = harness({ ...stored('AC filters'), idempotencyKey: 'old-key-0001' } as never, report);

    const created = await service.replacePhoto(office, JOB, PHOTO, { reason: 'Size not readable.', idempotencyKey: KEY }, file());

    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(tx.inspectionPhoto.delete).toHaveBeenCalledWith({ where: { id: PHOTO } });
    const written = tx.inspection.update.mock.calls[0]![0];
    expect(written.where).toEqual({ id: JOB });
    const next = written.data.servicesReport;
    expect(next.filters[0]).toMatchObject({ photoId: created.id, photoKey: KEY });
    // The other register keeps its own photograph.
    expect(next.filters[1]).toMatchObject({ photoId: 'another-photo', photoKey: 'other-key' });
    expect(next.services.pestControl).toMatchObject({ photoId: created.id, photoKey: KEY });
    expect(next.services.filterChange).toEqual(report.services.filterChange);
    expect(audits()[0]).toMatchObject({
      action: 'INSPECTION_PHOTO_ADDED_BY_OFFICE',
      metadata: { replacesPhotoId: PHOTO, serviceAnswersMoved: 2 },
    });
  });

  it('writes nothing to the answers when none named it', async () => {
    const { tx, service } = harness(stored('Pest control'), { services: {}, filters: [], filtersInstalled: [], notes: null });

    await service.replacePhoto(office, JOB, PHOTO, { reason: 'Wrong house.', idempotencyKey: KEY }, file());

    expect(tx.inspection.update).not.toHaveBeenCalled();
  });
});
