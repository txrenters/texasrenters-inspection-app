import 'reflect-metadata';

import { createHash } from 'node:crypto';

import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import { UserRole } from '@texasrenters/shared';

import { OfficePhotoUploadDto } from '../src/admin/admin.dto';
import { AdminService, OFFICE_UPLOAD_SOURCE } from '../src/admin/admin.service';
import type { AuthenticatedUser } from '../src/common/auth';
import { PresenceService } from '../src/realtime/presence.service';

/**
 * The office adds a photograph to an area from the console (the office,
 * 2026-12-12: "office should be able to upload evidence also ... directly to
 * the console"). Ids and names invented.
 */

const AREA = '30000000-0000-4000-8000-000000000001';
const ITEM = '30000000-0000-4000-8000-000000000002';
const ORG = '30000000-0000-4000-8000-000000000003';
const JOB = '30000000-0000-4000-8000-000000000004';
const KEY = 'office-upload-key-0001';

const office: AuthenticatedUser = {
  id: '30000000-0000-4000-8000-000000000005',
  authUserId: 'auth-office',
  organizationId: ORG,
  displayName: 'Ada Lane',
  roles: [UserRole.PROPERTY_ADMIN],
  permissions: ['inspections:manage'],
  mustChangePassword: false,
  principalType: 'USER',
};

const BYTES = Buffer.from('a photograph');
const file = (mimetype = 'image/jpeg') => ({
  originalname: 'stain.jpg',
  mimetype,
  size: BYTES.length,
  buffer: BYTES,
});

function harness(status = 'COMPLETED') {
  const tx = {
    inspectionPhoto: {
      create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => ({
        id: data.id,
        inspectionId: data.inspectionId,
        inspectionAreaId: data.inspectionAreaId,
        label: data.label,
        capturedAt: new Date('2026-12-12T15:00:00.000Z'),
      })),
    },
    auditLog: { create: jest.fn().mockResolvedValue({}) },
  };
  const prisma = {
    inspection: { findFirst: jest.fn().mockResolvedValue({ id: JOB, status, finalizedAt: new Date() }) },
    inspectionArea: { findFirst: jest.fn().mockResolvedValue({ id: AREA, propertyAreaId: 'catalog-area' }) },
    areaChecklistItem: { findFirst: jest.fn().mockResolvedValue({ id: ITEM }) },
    inspectionPhoto: { findUnique: jest.fn().mockResolvedValue(null) },
    $transaction: jest.fn(async (run: (client: typeof tx) => unknown) => run(tx)),
  };
  const storage = { putBytes: jest.fn().mockResolvedValue(undefined), delete: jest.fn().mockResolvedValue(undefined) };
  const service = new AdminService(
    prisma as never,
    new PresenceService(),
    undefined,
    undefined,
    undefined,
    storage as never,
  );
  return { tx, prisma, storage, service };
}

describe('the office adding a photograph to an area', () => {
  it('keeps it on a completed inspection as the office’s own, timed by the server, and says so in the history', async () => {
    const { tx, storage, service } = harness('COMPLETED');

    const kept = await service.uploadOfficePhoto(
      office,
      JOB,
      AREA,
      { idempotencyKey: KEY, checklistItemId: ITEM, label: '  Water stain above the window  ' },
      file(),
    );

    const data = tx.inspectionPhoto.create.mock.calls[0]![0].data;
    const sha256 = createHash('sha256').update(BYTES).digest('hex');
    expect(data).toMatchObject({
      organizationId: ORG,
      inspectionId: JOB,
      inspectionAreaId: AREA,
      checklistItemId: ITEM,
      capturedById: office.id,
      captureType: 'SUPPORTING_EVIDENCE',
      // Never a claimed capture time: a file from a computer carries none to trust.
      captureTimeSource: 'SERVER_RECEIPT',
      label: 'Water stain above the window',
      mimeType: 'image/jpeg',
      idempotencyKey: KEY,
      sha256,
      metadata: { captureSource: OFFICE_UPLOAD_SOURCE, originalName: 'stain.jpg' },
    });
    expect(data).not.toHaveProperty('capturedAt');
    expect(data.storageKey).toBe(`${ORG}/${JOB}/${AREA}/photos/${data.id}.jpg`);
    expect(storage.putBytes).toHaveBeenCalledWith(data.storageKey, BYTES, 'image/jpeg');
    expect(tx.auditLog.create.mock.calls[0]![0].data).toMatchObject({
      organizationId: ORG,
      actorUserId: office.id,
      action: 'INSPECTION_PHOTO_ADDED_BY_OFFICE',
      entityId: JOB,
      metadata: { photoId: data.id, inspectionAreaId: AREA, checklistItemId: ITEM, sha256, inspectionStatus: 'COMPLETED' },
    });
    expect(kept).toMatchObject({ id: data.id, inspectionAreaId: AREA });
  });

  it('answers a retried upload with the photograph already kept, storing nothing twice', async () => {
    const { tx, prisma, storage, service } = harness();
    prisma.inspectionPhoto.findUnique.mockResolvedValue({ id: 'kept', inspectionId: JOB, inspectionAreaId: AREA });

    const again = await service.uploadOfficePhoto(office, JOB, AREA, { idempotencyKey: KEY }, file());

    expect(again).toMatchObject({ id: 'kept' });
    expect(storage.putBytes).not.toHaveBeenCalled();
    expect(tx.inspectionPhoto.create).not.toHaveBeenCalled();
  });

  it('removes the stored file when the photograph cannot be written', async () => {
    const { tx, storage, service } = harness();
    tx.inspectionPhoto.create.mockRejectedValue(new Error('database unavailable'));

    await expect(
      service.uploadOfficePhoto(office, JOB, AREA, { idempotencyKey: KEY }, file()),
    ).rejects.toThrow('database unavailable');
    expect(storage.delete).toHaveBeenCalledWith(storage.putBytes.mock.calls[0]![0]);
    expect(tx.auditLog.create).not.toHaveBeenCalled();
  });

  it('refuses what is not a photograph, another inspection’s area or item, a cancelled inspection, and a key used elsewhere', async () => {
    const noFile = harness();
    await expect(
      noFile.service.uploadOfficePhoto(office, JOB, AREA, { idempotencyKey: KEY }),
    ).rejects.toMatchObject({ code: 'PHOTO_FILE_REQUIRED' });

    const wrongType = harness();
    for (const type of ['application/pdf', 'image/heic', 'image/svg+xml'])
      await expect(
        wrongType.service.uploadOfficePhoto(office, JOB, AREA, { idempotencyKey: KEY }, file(type)),
      ).rejects.toMatchObject({ code: 'PHOTO_TYPE_UNSUPPORTED' });

    const cancelled = harness('CANCELLED');
    await expect(
      cancelled.service.uploadOfficePhoto(office, JOB, AREA, { idempotencyKey: KEY }, file()),
    ).rejects.toMatchObject({ code: 'INSPECTION_CANCELLED' });

    const elsewhere = harness();
    elsewhere.prisma.inspectionArea.findFirst.mockResolvedValue(null);
    await expect(
      elsewhere.service.uploadOfficePhoto(office, JOB, AREA, { idempotencyKey: KEY }, file()),
    ).rejects.toMatchObject({ code: 'INSPECTION_AREA_NOT_FOUND' });
    // The area is looked for inside this inspection, never on its own.
    expect(elsewhere.prisma.inspectionArea.findFirst.mock.calls[0]![0].where).toEqual({ id: AREA, inspectionId: JOB });

    const foreignItem = harness();
    foreignItem.prisma.areaChecklistItem.findFirst.mockResolvedValue(null);
    await expect(
      foreignItem.service.uploadOfficePhoto(office, JOB, AREA, { idempotencyKey: KEY, checklistItemId: ITEM }, file()),
    ).rejects.toMatchObject({ code: 'CHECKLIST_ITEM_NOT_FOUND' });

    const usedKey = harness();
    usedKey.prisma.inspectionPhoto.findUnique.mockResolvedValue({ id: 'other', inspectionId: 'another-job', inspectionAreaId: 'another-area' });
    await expect(
      usedKey.service.uploadOfficePhoto(office, JOB, AREA, { idempotencyKey: KEY }, file()),
    ).rejects.toMatchObject({ code: 'PHOTO_KEY_IN_USE' });

    for (const { tx, storage } of [noFile, wrongType, cancelled, elsewhere, foreignItem, usedKey]) {
      expect(storage.putBytes).not.toHaveBeenCalled();
      expect(tx.inspectionPhoto.create).not.toHaveBeenCalled();
    }
  });

  it('looks the inspection up inside the caller’s organization', async () => {
    const { prisma, service } = harness();

    await service.uploadOfficePhoto(office, JOB, AREA, { idempotencyKey: KEY }, file());

    expect(JSON.stringify(prisma.inspection.findFirst.mock.calls[0]![0].where)).toContain(ORG);
  });
});

describe('office photo upload payload', () => {
  const problems = (body: Record<string, unknown>) => validate(plainToInstance(OfficePhotoUploadDto, body));

  it('needs a key, and bounds the caption', async () => {
    expect(await problems({ idempotencyKey: KEY })).toHaveLength(0);
    expect(await problems({ idempotencyKey: KEY, checklistItemId: ITEM, label: 'Stain' })).toHaveLength(0);
    expect(await problems({})).not.toHaveLength(0);
    expect(await problems({ idempotencyKey: 'short' })).not.toHaveLength(0);
    expect(await problems({ idempotencyKey: KEY, checklistItemId: 'not-a-uuid' })).not.toHaveLength(0);
    expect(await problems({ idempotencyKey: KEY, label: 'x'.repeat(121) })).not.toHaveLength(0);
  });
});
