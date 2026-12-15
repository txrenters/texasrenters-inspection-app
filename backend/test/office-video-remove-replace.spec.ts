import { GUARDS_METADATA } from '@nestjs/common/constants';
import { UserRole } from '@texasrenters/shared';

import { ApiAuthGuard, type AuthenticatedUser, PERMISSIONS_METADATA_KEY, PermissionsGuard } from '../src/common/auth';
import { OfficeVideoController } from '../src/media/inspection-video.controller';
import { InspectionVideoService } from '../src/media/inspection-video.service';
import { MediaProcessingService } from '../src/technician/media-processing.service';
import { OfficeVideoService, officeReplacementsPerDay } from '../src/media/office-video.service';
import { LIVE_RECORDING, REMOVED_WITH_ITS_VIDEO, retireRecording } from '../src/media/retire-recording';

/**
 * The office removes a room's video from a job, or uploads one in its place
 * (2026-12-15: "remove and replace photos or videos on the job reports").
 */

const office: AuthenticatedUser = {
  id: '10000000-0000-4000-8000-0000000000aa',
  authUserId: 'auth-office',
  organizationId: 'org-1',
  displayName: 'Office',
  roles: [UserRole.INSPECTION_SUPERVISOR],
  permissions: ['inspections:manage'],
  mustChangePassword: false,
  principalType: 'USER',
};

function txMock(overrides: { media?: unknown; claimed?: number; pending?: Array<{ id: string }>; stills?: unknown[] } = {}) {
  return {
    inspectionMedia: {
      findFirst: jest
        .fn()
        .mockResolvedValue('media' in overrides ? overrides.media : { id: 'video-1', inspectionId: 'insp-1', inspectionAreaId: 'area-1' }),
      updateMany: jest.fn().mockResolvedValue({ count: overrides.claimed ?? 1 }),
      findMany: jest.fn().mockResolvedValue([]),
      create: jest.fn().mockResolvedValue({ id: 'video-2' }),
    },
    inspectionFinding: {
      findMany: jest.fn().mockResolvedValue(overrides.pending ?? []),
      updateMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    findingReview: { create: jest.fn().mockResolvedValue({}) },
    inspectionPhoto: {
      findMany: jest.fn().mockResolvedValue(overrides.stills ?? []),
      deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    petObservation: {
      findMany: jest.fn().mockResolvedValue([]),
      update: jest.fn().mockResolvedValue({}),
    },
    auditLog: { create: jest.fn().mockResolvedValue({}) },
  };
}

describe('taking a recording off its job', () => {
  it('marks it removed, rejects its unreviewed findings and takes off its stills, keeping the video', async () => {
    const tx = txMock({
      pending: [{ id: 'finding-1' }, { id: 'finding-2' }],
      stills: [{ id: 'still-1', storageKey: 'k1', findingId: null, idempotencyKey: 'video-1-snapshot-1200' }],
    });
    tx.petObservation.findMany.mockResolvedValue([{ id: 'pet-1', photoIds: ['still-1', 'photo-9'] }]);

    const result = await retireRecording(tx as never, {
      organizationId: 'org-1',
      mediaId: 'video-1',
      actorUserId: office.id,
      reason: 'Recorded in the wrong unit.',
    });

    expect(result).toEqual({
      mediaId: 'video-1',
      inspectionId: 'insp-1',
      inspectionAreaId: 'area-1',
      findingsRejected: 2,
      stillsRemoved: 1,
    });
    // Claimed by the write, and only while still on the job.
    expect(tx.inspectionMedia.updateMany).toHaveBeenCalledWith({
      where: { id: 'video-1', ...LIVE_RECORDING },
      data: expect.objectContaining({ removedById: office.id, removedReason: 'Recorded in the wrong unit.' }),
    });
    // Every rejection is a review in the finding's history, under the office user.
    expect(tx.findingReview.create).toHaveBeenCalledTimes(2);
    expect(tx.findingReview.create).toHaveBeenCalledWith({
      data: { findingId: 'finding-1', reviewerId: office.id, status: 'REJECTED', reason: REMOVED_WITH_ITS_VIDEO },
    });
    expect(tx.inspectionFinding.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { inspectionMediaId: 'video-1', reviewStatus: 'PENDING_REVIEW' } }),
    );
    // Stills under a finding a person approved or corrected stay.
    const stillsWhere = tx.inspectionPhoto.findMany.mock.calls[0][0].where;
    expect(JSON.stringify(stillsWhere)).toContain('video-1-snapshot-');
    expect(JSON.stringify(stillsWhere)).toContain('video-1-ai-room-');
    expect(stillsWhere.inspectionId).toBe('insp-1');
    expect(stillsWhere.AND).toEqual([
      {
        OR: [
          { idempotencyKey: { startsWith: 'video-1-snapshot-' } },
          { idempotencyKey: { startsWith: 'video-1-ai-room-' } },
        ],
      },
      { OR: [{ findingId: null }, { finding: { reviewStatus: { notIn: ['APPROVED', 'EDITED'] } } }] },
    ]);
    expect(tx.inspectionPhoto.deleteMany).toHaveBeenCalledWith({ where: { id: { in: ['still-1'] } } });
    expect(tx.petObservation.update).toHaveBeenCalledWith({ where: { id: 'pet-1' }, data: { photoIds: ['photo-9'] } });
    // The history holds the rows taken off; nothing is said about deleting the video.
    expect(tx.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: 'INSPECTION_VIDEO_REMOVED_BY_OFFICE',
        entityId: 'insp-1',
        metadata: expect.objectContaining({
          mediaId: 'video-1',
          videoKept: true,
          findingsRejected: ['finding-1', 'finding-2'],
          stillsRemoved: [expect.objectContaining({ id: 'still-1', storageKey: 'k1' })],
        }),
      }),
    });
  });

  it('does nothing to a recording already off, or another organization’s', async () => {
    const tx = txMock({ media: null });
    await expect(
      retireRecording(tx as never, { organizationId: 'org-1', mediaId: 'video-1', actorUserId: office.id, reason: 'x x x' }),
    ).resolves.toBeNull();
    expect(tx.inspectionMedia.updateMany).not.toHaveBeenCalled();
    expect(tx.auditLog.create).not.toHaveBeenCalled();
  });

  it('does nothing when another removal claimed it first', async () => {
    const tx = txMock({ claimed: 0 });
    await expect(
      retireRecording(tx as never, { organizationId: 'org-1', mediaId: 'video-1', actorUserId: office.id, reason: 'x x x' }),
    ).resolves.toBeNull();
    expect(tx.findingReview.create).not.toHaveBeenCalled();
    expect(tx.auditLog.create).not.toHaveBeenCalled();
  });
});

const OLD_VIDEO = {
  id: 'video-1',
  propertyId: 'prop-1',
  inspectionAreaId: 'area-1',
  recordingType: 'PRIMARY_AREA',
  label: null,
  category: null,
  recordedAt: new Date('2026-12-10T15:00:00Z'),
  removedAt: null,
  replacesMediaId: null,
  readyAt: new Date('2026-12-10T15:05:00Z'),
};

const replaceInput = {
  reason: 'The first take has no sound.',
  filename: 'kitchen.mov',
  mimeType: 'video/quicktime',
  fileSize: 80_000_000,
  durationSeconds: 95.4,
  idempotencyKey: 'office-key-1',
};

function buildOffice(options: { video?: unknown; again?: unknown; today?: number } = {}) {
  const tx = txMock();
  const prisma = {
    inspectionMedia: {
      findFirst: jest
        .fn()
        .mockResolvedValueOnce('video' in options ? options.video : OLD_VIDEO)
        .mockResolvedValueOnce(options.again ?? null),
      count: jest.fn().mockResolvedValue(options.today ?? 0),
      update: jest.fn().mockResolvedValue({}),
    },
    $transaction: jest.fn((work: (client: unknown) => unknown) => work(tx)),
  };
  const stream = {
    createDirectUpload: jest.fn().mockResolvedValue({
      streamUid: 'uid-new',
      uploadUrl: 'https://upload.cloudflarestream.com/tus/new',
      expiresAt: '2026-12-15T20:00:00.000Z',
    }),
    deleteVideo: jest.fn().mockResolvedValue(undefined),
  };
  const mediaProcessing = { afterRecordingRemoved: jest.fn().mockResolvedValue(undefined) };
  const cache = { publish: jest.fn().mockResolvedValue(undefined) };
  const service = new OfficeVideoService(prisma as never, stream as never, mediaProcessing as never, cache as never);
  return { service, prisma, stream, tx, mediaProcessing, cache };
}

describe('the office removes a video', () => {
  it('takes it off, then has the room drawn again without it', async () => {
    const { service, tx, mediaProcessing, cache } = buildOffice();
    await expect(service.remove(office, 'insp-1', 'video-1', '  Recorded in the wrong unit. ')).resolves.toEqual({
      removed: true,
      findingsRejected: 0,
      stillsRemoved: 0,
    });
    expect(tx.inspectionMedia.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ removedReason: 'Recorded in the wrong unit.' }) }),
    );
    expect(mediaProcessing.afterRecordingRemoved).toHaveBeenCalledWith('org-1', 'insp-1', 'area-1');
    expect(cache.publish).toHaveBeenCalledWith({ type: 'inspection.changed', organizationId: 'org-1' });
  });

  it('asks why', async () => {
    const { service, prisma } = buildOffice();
    await expect(service.remove(office, 'insp-1', 'video-1', ' no')).rejects.toMatchObject({ code: 'REASON_REQUIRED' });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('finds the video only on this inspection in this organization', async () => {
    const { service, prisma } = buildOffice({ video: null });
    await expect(service.remove(office, 'insp-1', 'video-1', 'Wrong unit.')).rejects.toMatchObject({
      code: 'INSPECTION_MEDIA_NOT_FOUND',
    });
    expect(prisma.inspectionMedia.findFirst.mock.calls[0][0].where).toEqual({
      id: 'video-1',
      inspectionId: 'insp-1',
      organizationId: 'org-1',
    });
  });

  it('says so when it is already off', async () => {
    const { service } = buildOffice({ video: { ...OLD_VIDEO, removedAt: new Date() } });
    await expect(service.remove(office, 'insp-1', 'video-1', 'Wrong unit.')).rejects.toMatchObject({
      code: 'VIDEO_ALREADY_REMOVED',
    });
  });
});

describe('the office replaces a video', () => {
  it('opens an upload for a new recording in the same room, naming the one it replaces', async () => {
    const { service, stream, tx } = buildOffice();
    tx.inspectionMedia.findMany.mockResolvedValue([{ id: 'stale-replacement' }]);
    tx.inspectionMedia.findFirst.mockImplementation(({ where }: { where: { id: string } }) =>
      Promise.resolve({ id: where.id, inspectionId: 'insp-1', inspectionAreaId: 'area-1' }),
    );

    const session = await service.replaceSession(office, 'insp-1', 'video-1', replaceInput);

    expect(session).toEqual({
      videoId: 'video-2',
      streamUid: 'uid-new',
      uploadUrl: 'https://upload.cloudflarestream.com/tus/new',
      uploaded: false,
      uploadProtocol: 'tus',
      expiresAt: '2026-12-15T20:00:00.000Z',
    });
    expect(stream.createDirectUpload).toHaveBeenCalledWith(
      expect.objectContaining({ uploadLengthBytes: 80_000_000, maxDurationSeconds: expect.any(Number) }),
    );
    expect(tx.inspectionMedia.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          inspectionId: 'insp-1',
          inspectionAreaId: 'area-1',
          recordingType: 'PRIMARY_AREA',
          technicianId: office.id,
          providerMediaId: 'office-office-key-1',
          streamUid: 'uid-new',
          durationSeconds: 95,
          replacesMediaId: 'video-1',
          replaceReason: 'The first take has no sound.',
          processingStatus: 'PENDING',
        }),
      }),
    );
    // The earlier replacement that never arrived is set aside, not left to race this one.
    expect(tx.inspectionMedia.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'stale-replacement', ...LIVE_RECORDING } }),
    );
    expect(tx.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: 'INSPECTION_VIDEO_REPLACEMENT_STARTED',
        metadata: expect.objectContaining({ mediaId: 'video-2', replacesMediaId: 'video-1', setAside: ['stale-replacement'] }),
      }),
    });
  });

  it('stops at the day’s ceiling before Cloudflare is asked for anything', async () => {
    const { service, stream, prisma } = buildOffice({ today: officeReplacementsPerDay() });
    await expect(service.replaceSession(office, 'insp-1', 'video-1', replaceInput)).rejects.toMatchObject({
      status: 429,
      code: 'VIDEO_REPLACEMENTS_DAILY_LIMIT',
    });
    expect(stream.createDirectUpload).not.toHaveBeenCalled();
    expect(prisma.inspectionMedia.count).toHaveBeenCalledWith({
      where: { organizationId: 'org-1', replacesMediaId: { not: null }, createdAt: { gte: expect.any(Date) } },
    });
  });

  it('answers a repeat of a finished upload without another one', async () => {
    const { service, stream } = buildOffice({
      again: { id: 'video-2', streamUid: 'uid-new', uploadStatus: 'UPLOADED', readyAt: null, removedAt: null },
    });
    await expect(service.replaceSession(office, 'insp-1', 'video-1', replaceInput)).resolves.toMatchObject({
      videoId: 'video-2',
      uploaded: true,
      uploadUrl: null,
    });
    expect(stream.createDirectUpload).not.toHaveBeenCalled();
  });

  it('gives a repeat of an unfinished upload a fresh link on the same recording', async () => {
    const { service, stream, prisma, tx } = buildOffice({
      again: { id: 'video-2', streamUid: 'uid-lapsed', uploadStatus: 'SESSION_CREATED', readyAt: null, removedAt: null },
    });
    await expect(service.replaceSession(office, 'insp-1', 'video-1', replaceInput)).resolves.toMatchObject({
      videoId: 'video-2',
      streamUid: 'uid-new',
    });
    // The half-sent upload is dropped; it never became a video.
    expect(stream.deleteVideo).toHaveBeenCalledWith('uid-lapsed');
    expect(prisma.inspectionMedia.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'video-2' }, data: expect.objectContaining({ streamUid: 'uid-new' }) }),
    );
    expect(tx.inspectionMedia.create).not.toHaveBeenCalled();
    // A repeat is not counted against the day again.
    expect(prisma.inspectionMedia.count).not.toHaveBeenCalled();
  });

  it('does not replace a replacement still on its way', async () => {
    const { service, stream } = buildOffice({ video: { ...OLD_VIDEO, replacesMediaId: 'video-0', readyAt: null } });
    await expect(service.replaceSession(office, 'insp-1', 'video-1', replaceInput)).rejects.toMatchObject({
      code: 'REPLACEMENT_STILL_UPLOADING',
    });
    expect(stream.createDirectUpload).not.toHaveBeenCalled();
  });

  it('refuses what is not a video a room can have', async () => {
    const { service } = buildOffice();
    await expect(
      service.replaceSession(office, 'insp-1', 'video-1', { ...replaceInput, mimeType: 'video/webm' }),
    ).rejects.toMatchObject({ code: 'UNSUPPORTED_VIDEO_TYPE' });
    await expect(
      service.replaceSession(office, 'insp-1', 'video-1', { ...replaceInput, durationSeconds: 31 * 60 }),
    ).rejects.toMatchObject({ code: 'VIDEO_DURATION_INVALID' });
    await expect(
      service.replaceSession(office, 'insp-1', 'video-1', { ...replaceInput, fileSize: 3_000_000_000 }),
    ).rejects.toMatchObject({ code: 'VIDEO_TOO_LARGE' });
  });

  it('reads its daily ceiling from the environment, 20 by default', () => {
    expect(officeReplacementsPerDay({})).toBe(20);
    expect(officeReplacementsPerDay({ OFFICE_VIDEO_REPLACEMENTS_PER_DAY: '5' })).toBe(5);
    expect(officeReplacementsPerDay({ OFFICE_VIDEO_REPLACEMENTS_PER_DAY: 'lots' })).toBe(20);
  });
});

describe('the routes', () => {
  it('are for signed-in users who may edit inspections', () => {
    expect(Reflect.getMetadata(GUARDS_METADATA, OfficeVideoController)).toEqual([ApiAuthGuard, PermissionsGuard]);
    for (const handler of [OfficeVideoController.prototype.remove, OfficeVideoController.prototype.replaceSession])
      expect(Reflect.getMetadata(PERMISSIONS_METADATA_KEY, handler)).toEqual(['inspections:manage']);
  });
});

describe('Cloudflare’s word about a removed or replacing video', () => {
  function build(row: Record<string, unknown>) {
    const tx = txMock({ media: { id: 'video-1', inspectionId: 'insp-1', inspectionAreaId: 'area-1' } });
    const prisma = {
      inspectionMedia: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'video-2',
          processingStatus: 'PENDING',
          readyAt: null,
          organizationId: 'org-1',
          inspectionId: 'insp-1',
          inspectionAreaId: 'area-1',
          removedAt: null,
          replacesMediaId: null,
          replaceReason: null,
          technicianId: office.id,
          ...row,
        }),
        update: jest.fn().mockResolvedValue({}),
      },
      inspectionArea: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
      $transaction: jest.fn((work: (client: unknown) => unknown) => work(tx)),
    };
    const mediaProcessing = { queue: jest.fn(), afterVideoGivenUp: jest.fn() };
    const service = new InspectionVideoService(prisma as never, {} as never, mediaProcessing as never);
    return { service, prisma, tx, mediaProcessing };
  }

  it('leaves a removed video as it is and never analyses it', async () => {
    const { service, prisma, mediaProcessing } = build({ removedAt: new Date() });
    await expect(service.applyWebhook({ uid: 'uid-1', status: { state: 'ready' } })).resolves.toMatchObject({
      accepted: false,
      reason: 'REMOVED_VIDEO',
    });
    expect(prisma.inspectionMedia.update).not.toHaveBeenCalled();
    expect(mediaProcessing.queue).not.toHaveBeenCalled();
  });

  it('takes the replaced video off once the replacement is ready, then analyses the replacement', async () => {
    const { service, tx, mediaProcessing } = build({ replacesMediaId: 'video-1', replaceReason: 'No sound.' });
    await service.applyWebhook({ uid: 'uid-new', status: { state: 'ready' } });
    expect(tx.inspectionMedia.updateMany).toHaveBeenCalledWith({
      where: { id: 'video-1', ...LIVE_RECORDING },
      data: expect.objectContaining({ removedReason: 'No sound.', removedById: office.id, replacedByMediaId: 'video-2' }),
    });
    expect(mediaProcessing.queue).toHaveBeenCalledWith('video-2', 'org-1');
  });

  it('keeps the old video while the replacement is still being sent', async () => {
    const { service, prisma } = build({ replacesMediaId: 'video-1' });
    await service.applyWebhook({ uid: 'uid-new', status: { state: 'pendingupload' } });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
});

describe('what was drawn from a removed video', () => {
  function pipeline(options: { status: string; left: number }) {
    const prisma = {
      inspection: {
        findUnique: jest.fn().mockResolvedValue({ status: options.status, inspectionType: 'MOVE_OUT', lateVideosUntil: null }),
        updateMany: jest.fn().mockResolvedValue({ count: 0 }),
      },
      inspectionMedia: { count: jest.fn().mockResolvedValue(options.left) },
      inspectionComparison: { findUnique: jest.fn().mockResolvedValue({ id: 'comparison-1' }) },
    };
    const checklistPrefill = { afterLateVideo: jest.fn().mockResolvedValue(undefined) };
    const recordingSummary = { afterLateVideo: jest.fn().mockResolvedValue(undefined) };
    const comparison = { generate: jest.fn().mockResolvedValue(undefined) };
    const service = new MediaProcessingService(
      prisma as never,
      {} as never,
      {} as never,
      comparison as never,
      undefined,
      undefined,
      undefined,
      checklistPrefill as never,
      recordingSummary as never,
      {} as never,
    );
    return { service, prisma, checklistPrefill, recordingSummary, comparison };
  }

  it('writes the room again from the videos still on it, once, and draws the comparison again', async () => {
    const { service, prisma, recordingSummary, checklistPrefill, comparison } = pipeline({ status: 'REVIEW_REQUIRED', left: 1 });
    await service.afterRecordingRemoved('org-1', 'insp-1', 'area-1');
    expect(prisma.inspectionMedia.count).toHaveBeenCalledWith({
      where: { inspectionAreaId: 'area-1', ...LIVE_RECORDING, processingStatus: 'READY' },
    });
    expect(recordingSummary.afterLateVideo).toHaveBeenCalledTimes(1);
    expect(checklistPrefill.afterLateVideo).toHaveBeenCalledWith('org-1', 'insp-1', 'area-1');
    expect(comparison.generate).toHaveBeenCalledWith('insp-1');
  });

  it('spends no AI on a room with no video left', async () => {
    const { service, recordingSummary, checklistPrefill, comparison } = pipeline({ status: 'COMPLETED', left: 0 });
    await service.afterRecordingRemoved('org-1', 'insp-1', 'area-1');
    expect(recordingSummary.afterLateVideo).not.toHaveBeenCalled();
    expect(checklistPrefill.afterLateVideo).not.toHaveBeenCalled();
    expect(comparison.generate).toHaveBeenCalledWith('insp-1');
  });

  it('leaves a visit still being walked to the walk', async () => {
    const { service, recordingSummary, comparison } = pipeline({ status: 'IN_PROGRESS', left: 1 });
    await service.afterRecordingRemoved('org-1', 'insp-1', 'area-1');
    expect(recordingSummary.afterLateVideo).not.toHaveBeenCalled();
    expect(comparison.generate).not.toHaveBeenCalled();
  });
});
