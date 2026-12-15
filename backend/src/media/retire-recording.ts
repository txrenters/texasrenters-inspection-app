import { FindingReviewStatus, type Prisma } from '@prisma/client';

import { AI_ROOM_PHOTO_KEY_MARK } from '../technician/ai-filed-frames';

/**
 * A recording still on the job: not taken off by the office (2026-12-15).
 *
 * Spread into every read that shows, counts, waits on or analyses recordings.
 * A removed one keeps its row, its Stream video, its transcript and its AI
 * history, so the reads that account for evidence that existed -- erasing an
 * inspection, a technician's own upload queue, deleting a profile, whether an
 * area may be deleted -- leave it in.
 */
export const LIVE_RECORDING = { removedAt: null } satisfies Prisma.InspectionMediaWhereInput;

/** Why a removed recording's unreviewed findings were rejected, in the finding's history. */
export const REMOVED_WITH_ITS_VIDEO = 'Taken off with its video, which the office removed.';

/** The stills cut from one recording, by the keys they were filed under. */
export function stillsOf(mediaId: string): Prisma.InspectionPhotoWhereInput {
  return {
    OR: [
      { idempotencyKey: { startsWith: `${mediaId}-snapshot-` } },
      { idempotencyKey: { startsWith: `${mediaId}${AI_ROOM_PHOTO_KEY_MARK}` } },
    ],
  };
}

export interface RetiredRecording {
  mediaId: string;
  inspectionId: string;
  inspectionAreaId: string;
  findingsRejected: number;
  stillsRemoved: number;
}

/**
 * Takes a recording off its job, inside the caller's transaction.
 *
 * - The row is marked removed with who and why; nothing is deleted, and the
 *   Stream video is kept (Stream storage is never cleared of old videos).
 * - Its findings nobody has reviewed are rejected, so no report prints them;
 *   one a person approved or corrected stays, as that person's decision.
 * - The stills cut from it that no kept finding holds come off, as a photo the
 *   office removes does: the row goes, the file stays, the history lists them.
 *
 * Answers null when the recording is not this organization's or is already off.
 */
export async function retireRecording(
  tx: Prisma.TransactionClient,
  input: {
    organizationId: string;
    mediaId: string;
    actorUserId: string;
    reason: string;
    replacedByMediaId?: string | null;
    now?: Date;
  },
): Promise<RetiredRecording | null> {
  const now = input.now ?? new Date();
  const media = await tx.inspectionMedia.findFirst({
    where: { id: input.mediaId, organizationId: input.organizationId, ...LIVE_RECORDING },
    select: { id: true, inspectionId: true, inspectionAreaId: true },
  });
  if (!media) return null;

  // Claimed by the write itself, so two removals of one recording cannot both run.
  const { count } = await tx.inspectionMedia.updateMany({
    where: { id: media.id, ...LIVE_RECORDING },
    data: {
      removedAt: now,
      removedById: input.actorUserId,
      removedReason: input.reason,
      ...(input.replacedByMediaId ? { replacedByMediaId: input.replacedByMediaId } : {}),
    },
  });
  if (!count) return null;

  const pending = await tx.inspectionFinding.findMany({
    where: { inspectionMediaId: media.id, reviewStatus: FindingReviewStatus.PENDING_REVIEW },
    select: { id: true },
  });
  for (const finding of pending)
    await tx.findingReview.create({
      data: {
        findingId: finding.id,
        reviewerId: input.actorUserId,
        status: FindingReviewStatus.REJECTED,
        reason: REMOVED_WITH_ITS_VIDEO,
      },
    });
  if (pending.length)
    await tx.inspectionFinding.updateMany({
      where: { id: { in: pending.map((finding) => finding.id) } },
      data: { reviewStatus: FindingReviewStatus.REJECTED },
    });

  const stills = await tx.inspectionPhoto.findMany({
    where: {
      inspectionId: media.inspectionId,
      // Both conditions are ORs of their own, so they are ANDed by name: a
      // second OR beside the first would replace it, and match every photo.
      AND: [
        stillsOf(media.id),
        {
          OR: [
            { findingId: null },
            { finding: { reviewStatus: { notIn: [FindingReviewStatus.APPROVED, FindingReviewStatus.EDITED] } } },
          ],
        },
      ],
    },
    select: { id: true, storageKey: true, findingId: true, idempotencyKey: true },
  });
  if (stills.length) {
    const ids = stills.map((still) => still.id);
    await tx.inspectionPhoto.deleteMany({ where: { id: { in: ids } } });
    // A pet sighting lists its photographs by id; it must not point at nothing.
    const sightings = await tx.petObservation.findMany({
      where: { inspectionId: media.inspectionId, photoIds: { hasSome: ids } },
      select: { id: true, photoIds: true },
    });
    for (const sighting of sightings)
      await tx.petObservation.update({
        where: { id: sighting.id },
        data: { photoIds: sighting.photoIds.filter((id) => !ids.includes(id)) },
      });
  }

  await tx.auditLog.create({
    data: {
      organizationId: input.organizationId,
      actorUserId: input.actorUserId,
      action: 'INSPECTION_VIDEO_REMOVED_BY_OFFICE',
      entityType: 'Inspection',
      entityId: media.inspectionId,
      metadata: {
        mediaId: media.id,
        inspectionAreaId: media.inspectionAreaId,
        reason: input.reason,
        replacedByMediaId: input.replacedByMediaId ?? null,
        videoKept: true,
        findingsRejected: pending.map((finding) => finding.id),
        // The rows taken off; their files are kept and can be put back by hand.
        stillsRemoved: stills,
      },
    },
  });

  return {
    mediaId: media.id,
    inspectionId: media.inspectionId,
    inspectionAreaId: media.inspectionAreaId,
    findingsRejected: pending.length,
    stillsRemoved: stills.length,
  };
}
