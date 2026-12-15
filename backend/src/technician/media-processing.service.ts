import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Inject, Injectable, Logger, Optional, type OnModuleInit } from '@nestjs/common';
import {
  AiAnalysisStatus,
  AiProvider,
  FindingReviewStatus,
  FindingSource,
  InspectionStatus,
  InspectionType,
  MediaProcessingStatus,
  MediaUploadStatus,
  PhotoCaptureType,
  type Prisma,
  TranscriptionStatus,
} from '@prisma/client';
import { findingRestatesChecklist } from '@texasrenters/shared';
import { z } from 'zod';

import { ApplicationError } from '../common/errors';
import { PrismaService } from '../common/prisma.service';
import { withSystemTenant, withTenant } from '../database/tenant-context';
import { AiGuidanceService } from '../admin/ai-guidance.service';
import {
  AiProviderSettingsService,
  type AiTokenUsage,
} from '../admin/ai-provider-settings.service';
import { ComparisonService } from '../admin/comparison.service';
import { thumbnailKeyFor } from '../common/object-storage';
import { InspectionMediaStorageService } from './inspection-media-storage.service';
import {
  deepgramApiKey,
  requestDeepgramTranscription,
  requestDeepgramTranscriptionFromUrl,
} from './deepgram-transcription';
import { isInventedLine, isLikelySilence, withoutInventedSentences } from './invented-speech';
import { CloudflareStreamService } from '../media/cloudflare-stream.service';
import { captureTimeForFrame } from '../common/photo-capture-time';
import { fetchStreamFrame, markerPhotoKey, readFrameMarkers, readMarkers } from './marker-frames';
import { removeOrphanedAiFrames } from './ai-filed-frames';
import { houseRulesLines } from './house-rules';
import { ROOM_SUMMARY_TITLE, ROOM_SUMMARY_WHERE } from './room-summary';
import { VisualReviewService } from './visual-review.service';
import { TechnicianEventsGateway } from '../realtime/technician-events.gateway';
import { ChecklistPrefillService } from './checklist-prefill.service';
import { RecordingSummaryService } from './recording-summary.service';
import { LIVE_RECORDING } from '../media/retire-recording';

// 4: the transcript carries its timings, the move-out baseline is the
// comparison's move-in with its checklist, and reviewed findings are not raised
// again on a re-run. 5: the office's house rules and its recent decisions.
// 7: every problem, one per finding, titled and described specifically, and
// no stock advice in recommendedReview. 8: no finding that only repeats a
// checklist answer, and a title of at most eight words -- the report prints it
// as the checklist row's comment. 9: no timestamp rule for "a checklist item
// nobody talks about", which still asked for one; and what still only says a
// failed answer back is dropped before it is stored (`withoutChecklistEchoes`).
export const PROMPT_VERSION = '9';
const SCHEMA_VERSION = '1';
const MAX_DIRECT_TRANSCRIPTION_BYTES = 24_000_000; // OpenAI hard limit is 25 MB.

/**
 * How long one analysis call may take. The provider calls had no limit, and a
 * call that never answered kept its recording in `inFlight` until the process
 * restarted, refusing every retry and every re-run in the meantime.
 */
const ANALYSIS_TIMEOUT_MS = 180_000;

/** A re-run of the analysis on a recording that already had one; see `reanalyze`. */
export const REANALYSIS_STARTED_EVENT = 'REANALYSIS_STARTED';
export const REANALYSIS_COMPLETED_EVENT = 'REANALYSIS_COMPLETED';
export const REANALYSIS_FAILED_EVENT = 'REANALYSIS_FAILED';

/** The AI's look at the recording's frames; see `VisualReviewService`. */
export const VISUAL_REVIEW_COMPLETED_EVENT = 'VISUAL_REVIEW_COMPLETED';
export const VISUAL_REVIEW_FAILED_EVENT = 'VISUAL_REVIEW_FAILED';

/** One spoken line of a narration, at whole seconds of the recording. */
export type TranscriptLine = { startSeconds: number; endSeconds: number; text: string };

/**
 * A narration, with its timings when the provider gave them.
 *
 * `timed` is false for the single whole-recording segment stored when there
 * were none: that line spans the entire video and says nothing about when
 * anything was said.
 */
export type Transcript = { text: string; lines: TranscriptLine[]; timed: boolean };

/**
 * Whole seconds, inside the recording, for the integer columns.
 *
 * Deepgram reports utterance times as fractions of a second and
 * `TranscriptSegment` stores integers; the OpenAI path already rounded, the
 * Deepgram one wrote the fractions straight through.
 */
export function transcriptLines(
  segments: ReadonlyArray<{ startSeconds: number; endSeconds: number; text: string }>,
  durationSeconds: number,
): TranscriptLine[] {
  const limit = Math.max(0, Math.round(durationSeconds));
  return segments
    .map((segment) => {
      const startSeconds = Math.min(limit, Math.max(0, Math.floor(segment.startSeconds)));
      return {
        startSeconds,
        endSeconds: Math.min(limit, Math.max(startSeconds, Math.ceil(segment.endSeconds))),
        text: segment.text.trim(),
      };
    })
    .filter((line) => line.text.length > 0);
}

/** A transcript from its stored lines; see `Transcript.timed`. */
export function transcriptFrom(
  lines: TranscriptLine[],
  durationSeconds: number,
  text = lines.map((line) => line.text).join(' '),
): Transcript {
  const wholeRecording =
    lines.length === 1 &&
    lines[0].startSeconds === 0 &&
    lines[0].endSeconds >= Math.round(durationSeconds);
  return { text, lines, timed: lines.length > 0 && !wholeRecording };
}

/**
 * The narration as the analysis reads it: one line per utterance, each opening
 * with the seconds it was spoken at.
 *
 * Those seconds are what a finding's timestamp is for. The model used to get
 * the narration as one untimed block, so it had nothing to cite: on a move-out
 * on 2026-10-01, 39 of 49 findings came back at 0:00 and the rest at evenly
 * spaced guesses, and a reviewer had to scrub the whole recording to find each.
 */
export function formatTranscript(transcript: Transcript) {
  if (!transcript.timed) return transcript.text;
  return transcript.lines
    .map((line) => `[${line.startSeconds}-${line.endSeconds}s] ${line.text}`)
    .join('\n');
}

/** "clean, DAMAGED, working" — one checklist answer, as the prompt states it. */
function describeAnswer(answer: {
  isClean: boolean | null;
  isUndamaged: boolean | null;
  isWorking: boolean | null;
}) {
  const axis = (value: boolean | null, yes: string, no: string) =>
    value === null ? 'not assessed' : value ? yes : no;
  return `${axis(answer.isClean, 'clean', 'NOT clean')}, ${axis(
    answer.isUndamaged,
    'undamaged',
    'DAMAGED',
  )}, ${axis(answer.isWorking, 'working', 'NOT working')}`;
}

/**
 * What the analysis is told about the move-in. `established` is whether there
 * is one to compare against at all, which decides more than the wording: a
 * move-out finding with no baseline cannot lean toward the tenant.
 */
type Baseline = { text: string | null; established: boolean };

// Moved to `marker-frames`; re-exported for the readers that import it here.
export { readFrameMarkers };

/** How long the signed frame URL for one recording's markers may be used. */
const MARKER_FRAME_TOKEN_TTL_SECONDS = 10 * 60;

export { ROOM_SUMMARY_TITLE, ROOM_SUMMARY_WHERE };

/**
 * The event a failed run of transcription and analysis leaves behind, with the
 * reason. Also how many runs a recording has used, for the automatic retry in
 * `InspectionVideoService.retryFailedAnalysis`.
 */
export const PROCESSING_FAILED_EVENT = 'PROCESSING_FAILED';

/** The event every run of transcription and analysis starts with. Counts the runs a restart left unfinished. */
export const PROCESSING_STARTED_EVENT = 'PROCESSING_STARTED';

/**
 * Runs of transcription and analysis on one recording before a person has to
 * look: the first, and two automatic retries. Each run is paid for, and one
 * that fails the same way three times is not a passing blip. Shared by the
 * five-minute retry (`InspectionVideoService.retryFailedAnalysis`, counting
 * failures) and the recovery after a restart (`recoverInterrupted`, counting
 * starts, because a run the restart cut short leaves no failure behind).
 */
export const MAX_ANALYSIS_ATTEMPTS = 3;

/**
 * A room video the technician's phone never finished sending, given up on once
 * the inspection's wait for it ran out (2026-11-14). Taken again should it turn
 * up later; see `InspectionVideoService.settleOverdueLateVideos`.
 */
export const VIDEO_NEVER_ARRIVED = 'VIDEO_NEVER_ARRIVED';

/** How long a submitted inspection waits for videos its phone was still sending (the office, 2026-11-14). */
export const LATE_VIDEO_WAIT_MS = 24 * 60 * 60_000;

/**
 * A recording whose bytes have not reached the server: no upload confirmed, not
 * encoded, and nothing started on it. What a submitted inspection is still
 * waiting for from the phone.
 */
export const undeliveredVideoWhere = {
  // One the office took off is not waited for (2026-12-15).
  removedAt: null,
  uploadStatus: { not: MediaUploadStatus.UPLOADED },
  readyAt: null,
  processingStatus: MediaProcessingStatus.PENDING,
} satisfies Prisma.InspectionMediaWhereInput;

/** Where the office has taken a submitted inspection on by hand, past where the pipeline moves it. */
const REVIEW_STATUSES_BY_HAND: InspectionStatus[] = [
  InspectionStatus.UNDER_REVIEW,
  InspectionStatus.TBD,
  InspectionStatus.FOLLOW_UP_REQUIRED,
];

/** Recordings a restart picks up again at most. */
const RECOVERED_PER_RESTART = 25;

// Biases the speech model toward inspection vocabulary; helps with accented
// and non-native English narration. Language itself is auto-detected.
const TRANSCRIPTION_DOMAIN_HINT =
  'Property inspection walkthrough narrated by a field technician, possibly with a strong accent ' +
  'or in a language other than English. Typical terms: room names, walls, flooring, ceiling, ' +
  'plumbing, appliances, fixtures, damage, scratches, stains, leaks, mold, working condition. ' +
  // "undamaged" and "damaged" are near-homophones in running speech and exact
  // opposites in the report. A real walkthrough came back with "clean and
  // damaged" where the technician had said "clean and undamaged", inverting
  // three findings. Listing both forms biases the recogniser toward hearing the
  // prefix; it does not guarantee it, which is why the checklist answers — not
  // this transcript — are what the analysis treats as authoritative.
  'Technicians grade each item as clean or dirty, undamaged or damaged, working or not working. ' +
  'The words "undamaged" and "not damaged" are common; do not transcribe them as "damaged".';

const findingItemSchema = z.object({
  findingType: z.enum(['POSSIBLE_NEW_DAMAGE', 'EXISTING_CONDITION', 'MAINTENANCE', 'NO_CHANGE']),
  category: z.string().min(1).max(80),
  title: z.string().min(1).max(160),
  description: z.string().min(1).max(2000),
  baselineCondition: z.string().max(1000).catch(''),
  comparisonResult: z.enum([
    'EXISTING_CONDITION',
    'POSSIBLE_NEW_DAMAGE',
    'NO_MATERIAL_CHANGE',
    'NORMAL_WEAR',
    'OWNER_MAINTENANCE',
    'MISSING_EVIDENCE',
    'INSUFFICIENT_DATA',
  ]),
  // Rounded rather than discarded: "12.5" is a moment in the recording, and
  // `.int()` used to turn it into 0:00. Anything that is not a number still is.
  videoTimestampStart: z.number().nonnegative().transform(Math.round).catch(0),
  videoTimestampEnd: z.number().nonnegative().transform(Math.round).catch(0),
  severity: z.enum(['LOW', 'MEDIUM', 'HIGH']),
  possibleResponsibility: z.enum([
    'TENANT_REVIEW_REQUIRED',
    'OWNER_REVIEW_REQUIRED',
    'UNDETERMINED',
  ]),
  confidence: z.number().min(0).max(1),
  // Empty unless there is something particular to check. Required to be a
  // sentence, it was filled with the same advice on every finding -- "compare
  // the move-in and move-out" -- which a reviewer learns to skip (the office,
  // 2026-10-06).
  recommendedReview: z.string().max(500).catch(''),
});
// Room summary plus one finding per problem: a move-out room can have twenty.
export const analysisResponseSchema = z.array(findingItemSchema).max(40);

/**
 * Takes the tenant lean off a finding that has nothing to rest it on.
 *
 * `TENANT_REVIEW_REQUIRED` is the AI suggesting that a deposit question exists.
 * It cannot exist for a condition the AI itself calls pre-existing or normal
 * wear, and on a move-out with no move-in to compare against nothing tells new
 * damage from old at all. The prompt says so; this makes it true whatever the
 * model answers. A person can still decide the tenant is responsible. The AI
 * may not be the one to suggest it.
 */
export function withoutUnfoundedTenantLean(
  item: z.infer<typeof findingItemSchema>,
  moveOutWithoutBaseline: boolean,
): z.infer<typeof findingItemSchema> {
  if (item.possibleResponsibility !== 'TENANT_REVIEW_REQUIRED') return item;
  const unfounded =
    moveOutWithoutBaseline ||
    item.findingType === 'EXISTING_CONDITION' ||
    item.comparisonResult === 'EXISTING_CONDITION' ||
    item.comparisonResult === 'NORMAL_WEAR';
  return unfounded ? { ...item, possibleResponsibility: 'UNDETERMINED' } : item;
}

/**
 * The findings left once those that only say a failed checklist answer back
 * are taken out.
 *
 * The prompt has asked for none since version 8, but asking is all it did,
 * and before that it asked for them: one per failed axis, from every recording
 * of the room, worded a new way each time (20906 Greenfield Trl's move-out:
 * 372 findings, the Kitchen's "Floor and coverings" row scored N, N, N and
 * filed again for each axis). The row already says it, on the report and on
 * the comparison.
 * A finding about a row that passed, or nobody scored, is not an echo of
 * anything and is left for a person; so is one whose description says what is
 * wrong or where (see `findingRestatesChecklist`).
 */
export function withoutChecklistEchoes<T extends { title: string; description: string }>(
  findings: T[],
  answers: ReadonlyArray<{
    label: string;
    keywords?: string[];
    isClean: boolean | null;
    isUndamaged: boolean | null;
    isWorking: boolean | null;
  }>,
  roomName: string,
): T[] {
  const failed = answers.filter(
    (answer) => answer.isClean === false || answer.isUndamaged === false || answer.isWorking === false,
  );
  return findings.filter(
    (finding) => !failed.some((answer) => findingRestatesChecklist(finding, answer, roomName)),
  );
}

const openAiTextSchema = z.object({
  output: z.array(
    z.object({
      type: z.string(),
      content: z.array(z.object({ type: z.string(), text: z.string().optional() })).optional(),
    }),
  ),
  usage: z
    .object({
      input_tokens: z.number().int().nonnegative(),
      output_tokens: z.number().int().nonnegative(),
      total_tokens: z.number().int().nonnegative(),
    })
    .optional(),
});
const anthropicTextSchema = z.object({
  content: z.array(z.object({ type: z.string(), text: z.string().optional() })),
  usage: z
    .object({
      input_tokens: z.number().int().nonnegative(),
      output_tokens: z.number().int().nonnegative(),
    })
    .optional(),
});

export function extractJsonArray(text: string) {
  const stripped = text
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '');
  const start = stripped.indexOf('[');
  const end = stripped.lastIndexOf(']');
  return start >= 0 && end > start ? stripped.slice(start, end + 1) : stripped;
}

/**
 * The real (database-backed) processing pipeline for uploaded room videos:
 * transcription via OpenAI audio models, findings analysis via the
 * organization's active AI provider, and lifecycle bookkeeping. Findings are
 * always created PENDING_REVIEW — humans approve or reject them.
 */
@Injectable()
export class MediaProcessingService implements OnModuleInit {
  private readonly logger = new Logger(MediaProcessingService.name);
  private readonly inFlight = new Set<string>();

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(InspectionMediaStorageService)
    private readonly storage: InspectionMediaStorageService,
    @Inject(AiProviderSettingsService) private readonly aiSettings: AiProviderSettingsService,
    @Optional() @Inject(ComparisonService) private readonly comparison?: ComparisonService,
    // Optional so the pipeline still constructs on a deployment with no
    // Cloudflare account, where every recording is bucket-backed anyway.
    @Optional() @Inject(CloudflareStreamService) private readonly stream?: CloudflareStreamService,
    @Optional() @Inject(VisualReviewService) private readonly visualReview?: VisualReviewService,
    // The office's house rules and past decisions, read into every analysis.
    @Optional() @Inject(AiGuidanceService) private readonly guidance?: AiGuidanceService,
    // The checklist rows nobody ticked, filled from the narration on review.
    @Optional()
    @Inject(ChecklistPrefillService)
    private readonly checklistPrefill?: ChecklistPrefillService,
    // Each room's narration summarized for the report, on review.
    @Optional()
    @Inject(RecordingSummaryService)
    private readonly recordingSummary?: RecordingSummaryService,
    // The office told once a submitted inspection's late videos are settled.
    @Optional()
    @Inject(TechnicianEventsGateway)
    private readonly events?: TechnicianEventsGateway,
  ) {}

  /**
   * The AI's look at the recording itself, when the office has switched it on.
   *
   * Never fails the pipeline: the narration's findings are already stored, and
   * a recording whose frames could not be looked at is still reviewable the way
   * every recording was before this existed. The outcome is an event either way.
   */
  private async lookAtTheVideo(mediaId: string, organizationId: string) {
    if (!this.visualReview) return;
    try {
      if (!(await this.visualReview.enabled(organizationId))) return;
      const result = await this.visualReview.review(mediaId, organizationId);
      if (result)
        await this.event(mediaId, VISUAL_REVIEW_COMPLETED_EVENT, {
          checked: result.checked,
          suggested: result.suggested,
          spotted: result.spotted,
          // A move-in's wide frames of the room and its items, filed as its photographs.
          roomPhotos: result.roomPhotos,
          tokens: result.usage.totalTokens,
        });
    } catch (error) {
      this.logger.warn(
        `Visual review failed for media ${mediaId}: ${error instanceof Error ? error.message : String(error)}`,
      );
      await this.event(mediaId, VISUAL_REVIEW_FAILED_EVENT, {
        message:
          error instanceof ApplicationError
            ? error.message
            : 'The AI could not look at this recording.',
      });
    }
  }

  /** Recover recordings that were uploaded before this pipeline existed or
   *  whose processing died with the server (stuck PENDING/PROCESSING). */
  onModuleInit() {
    if (process.env.NODE_ENV === 'test') return;
    setImmediate(() => void this.recoverInterrupted());
  }

  /**
   * Queue again the recordings a restart left unprocessed, a bounded few.
   *
   * Every release restarts the backend, and a run cut short leaves its
   * recording at PROCESSING with no failure recorded, so nothing else picks it
   * up. But this used to take any 25 such recordings on every start, with no
   * count of how often each had been tried: a recording that kept the process
   * from finishing would be transcribed -- and paid for -- once per restart,
   * for good. So:
   *
   * - **At most `MAX_ANALYSIS_ATTEMPTS` runs**, counted by the runs started.
   *   Past that a person decides (the technician's Retry, or the office's
   *   re-analysis), and the log says which recordings are waiting on one.
   * - **Not a Cloudflare upload still encoding.** Its webhook, or the
   *   five-minute reconcile, starts its processing once there is a video to
   *   read; asking before that only fails it.
   * - **Newest first**, so old recordings past their runs cannot crowd out one
   *   that has some left.
   *
   * Cross-organization by design: the recordings belong to whichever tenants
   * happened to be mid-upload, and each queued item carries its own
   * organization, so the work that follows is scoped even though finding it
   * was not. Never throws.
   */
  async recoverInterrupted(): Promise<{ checked: number; queued: number; exhausted: number }> {
    try {
      return await withSystemTenant(async () => {
        const stuck = await this.prisma.inspectionMedia.findMany({
          where: {
            ...LIVE_RECORDING,
            processingStatus: { in: [MediaProcessingStatus.PENDING, MediaProcessingStatus.PROCESSING] },
            OR: [{ streamUid: null }, { readyAt: { not: null } }],
          },
          orderBy: { updatedAt: 'desc' },
          take: RECOVERED_PER_RESTART * 2,
          select: {
            id: true,
            organizationId: true,
            _count: { select: { processingEvents: { where: { eventType: PROCESSING_STARTED_EVENT } } } },
          },
        });
        const due = stuck.filter((media) => media._count.processingEvents < MAX_ANALYSIS_ATTEMPTS);
        const exhausted = stuck.length - due.length;
        const queued = due.slice(0, RECOVERED_PER_RESTART);
        if (exhausted)
          this.logger.warn({
            event: 'media_recovery_attempts_exhausted',
            mediaIds: stuck
              .filter((media) => media._count.processingEvents >= MAX_ANALYSIS_ATTEMPTS)
              .map((media) => media.id),
            detail: `Left for a person: ${MAX_ANALYSIS_ATTEMPTS} runs each, none finished.`,
          });
        if (queued.length) this.logger.log(`Recovering ${queued.length} unprocessed recording(s).`);
        for (const media of queued) this.queue(media.id, media.organizationId);
        return { checked: stuck.length, queued: queued.length, exhausted };
      });
    } catch (error) {
      this.logger.warn(`Startup recovery scan failed: ${String(error)}`);
      return { checked: 0, queued: 0, exhausted: 0 };
    }
  }

  /** Fire-and-forget: uploads must not wait for transcription and analysis. */
  queue(mediaId: string, organizationId: string) {
    setImmediate(() => {
      // Runs after the response, so the request's tenant scope is long gone —
      // but the organization was passed in, so this re-establishes it rather
      // than falling back to system access.
      void withTenant(organizationId, () => this.process(mediaId, organizationId)).catch((error) => {
        this.logger.error(
          `Unhandled processing failure for media ${mediaId}`,
          error instanceof Error ? error.stack : String(error),
        );
      });
    });
  }

  /** A recording with everything transcription and analysis read from it. */
  private loadMedia(mediaId: string, organizationId: string) {
    return this.prisma.inspectionMedia.findFirst({
      // One the office took off is never transcribed or analysed (2026-12-15).
      where: { id: mediaId, organizationId, ...LIVE_RECORDING },
      select: {
        id: true,
        inspectionId: true,
        providerMediaId: true,
        storageKey: true,
        // Present only for a Cloudflare Stream recording, which has no bucket
        // object and is transcribed from a signed provider URL instead.
        streamUid: true,
        mimeType: true,
        durationSeconds: true,
        processingStatus: true,
        // Whether Cloudflare encoded it, which decides if a failed run is tried again.
        readyAt: true,
        // Needed to cut technician-marked frames out of the video below.
        captureSummary: true,
        // And to say when each of those frames was: the take's end, less its
        // length, plus the marker.
        recordedAt: true,
        inspectionAreaId: true,
        technicianId: true,
        organizationId: true,
        inspectionArea: {
          select: {
            propertyArea: {
              select: {
                id: true,
                name: true,
                floor: { select: { name: true } },
                baselineConditions: {
                  orderBy: { baselineInspection: { inspectedAt: 'desc' } },
                  take: 1,
                  select: { conditionSummary: true, knownDefects: true },
                },
              },
            },
            inspection: { select: { inspectionType: true, baselineInspectionId: true } },
          },
        },
      },
    });
  }

  async process(mediaId: string, organizationId: string) {
    if (this.inFlight.has(mediaId)) return;
    this.inFlight.add(mediaId);
    try {
      const media = await this.loadMedia(mediaId, organizationId);
      if (!media || media.processingStatus === MediaProcessingStatus.READY) return;

      await this.prisma.inspectionMedia.update({
        where: { id: media.id },
        data: { processingStatus: MediaProcessingStatus.PROCESSING },
      });
      await this.event(media.id, PROCESSING_STARTED_EVENT, {});

      try {
        // A run after one that failed later on -- the analysis, a restart --
        // reads the narration it already paid for. Every retry used to
        // transcribe the whole recording again: the five-minute retry up to
        // three times, the technician's Retry button each press, and every
        // restart while it sat unfinished, each one a new bill from Deepgram or
        // OpenAI for the same words. Timed or not: a provider that gave no
        // timings the first time will not give them the second.
        const stored = await this.storedTranscript(media.id, media.durationSeconds, { requireTimings: false });
        const transcript = stored ?? (await this.transcribe(media, organizationId));
        // Full transcripts belong in the protected transcription tables, not
        // operational event payloads or logs.
        await this.event(media.id, 'TRANSCRIPTION_COMPLETED', {
          characters: transcript.text.length,
          ...(stored ? { reused: true } : {}),
        });

        const findingCount = await this.analyze(media, transcript, organizationId);
        await this.event(media.id, 'ANALYSIS_COMPLETED', { findingCount });
        // Before READY, so the inspection reaches review with the AI's look at
        // the video already beside each finding.
        await this.lookAtTheVideo(media.id, organizationId);

        await this.prisma.inspectionMedia.update({
          where: { id: media.id },
          data: { processingStatus: MediaProcessingStatus.READY },
        });
        // Never throws: the recording is processed whatever happens next, and
        // this catch would otherwise call it failed.
        await this.afterVideoProcessed(organizationId, media.inspectionId, media.inspectionAreaId);
      } catch (error) {
        const message =
          error instanceof ApplicationError
            ? error.message
            : 'Processing failed unexpectedly. Retry from the uploads screen.';
        this.logger.error(
          `Processing failed for media ${media.id}`,
          error instanceof Error ? error.stack : String(error),
        );
        await this.prisma.inspectionMedia.update({
          where: { id: media.id },
          data: { processingStatus: MediaProcessingStatus.FAILED },
        });
        await this.event(media.id, PROCESSING_FAILED_EVENT, { message });
        /**
         * When nothing will run it again, the inspection stops waiting on it
         * (2026-11-14). The five-minute retry only takes a recording Cloudflare
         * encoded, up to `MAX_ANALYSIS_ATTEMPTS` runs; past that, or for one it
         * never takes, this was the last word -- and as the last recording of a
         * submitted inspection it left that inspection submitted for good. One a
         * retry will take up is left to it, as before.
         */
        // Unsure means a retry is coming: the inspection waits, as it always did.
        if (!(await this.retryComes(media).catch(() => true)))
          await this.afterVideoGivenUp(organizationId, media.inspectionId);
      }
    } finally {
      this.inFlight.delete(mediaId);
    }
  }

  /** Re-queue a failed or stalled recording owned by this technician. */
  async reprocess(organizationId: string, technicianId: string, mediaId: string) {
    const media = await this.prisma.inspectionMedia.findFirst({
      where: { id: mediaId, organizationId, technicianId, ...LIVE_RECORDING },
      select: { id: true, processingStatus: true },
    });
    if (!media)
      throw new ApplicationError(404, 'INSPECTION_MEDIA_NOT_FOUND', 'Room video not found.');
    if (media.processingStatus === MediaProcessingStatus.READY)
      return { queued: false, processingStatus: media.processingStatus };
    if (media.processingStatus === MediaProcessingStatus.PROCESSING && this.inFlight.has(mediaId))
      return { queued: false, processingStatus: media.processingStatus };
    this.queue(mediaId, organizationId);
    return { queued: true, processingStatus: MediaProcessingStatus.PROCESSING };
  }

  /**
   * Run the AI analysis again on a recording that already went through it.
   *
   * For the office, after the analysis itself improves: `process` stops at a
   * READY recording, so nothing analysed under an older prompt could ever be
   * looked at again. Authorization is the caller's
   * (`InspectionVideoService.reanalyze`).
   *
   * The recording keeps its status throughout. It stays playable and its area
   * stays as it was; progress is told by REANALYSIS_* events instead, and a
   * failed re-run leaves the earlier findings exactly where they were, because
   * `analyze` replaces them only once a new set has passed validation. Reviewed
   * findings are never replaced.
   *
   * Returns false when the recording is already being worked on. Claimed here,
   * synchronously, so two clicks cannot both start one.
   */
  reanalyze(mediaId: string, organizationId: string) {
    if (this.inFlight.has(mediaId)) return false;
    this.inFlight.add(mediaId);
    setImmediate(() => {
      void withTenant(organizationId, () => this.runReanalysis(mediaId, organizationId)).catch(
        (error) => {
          this.inFlight.delete(mediaId);
          this.logger.error(
            `Unhandled re-analysis failure for media ${mediaId}`,
            error instanceof Error ? error.stack : String(error),
          );
        },
      );
    });
    return true;
  }

  private async runReanalysis(mediaId: string, organizationId: string) {
    try {
      const media = await this.loadMedia(mediaId, organizationId);
      if (!media) return;
      await this.event(media.id, REANALYSIS_STARTED_EVENT, {});
      try {
        // The stored narration when it has its timings: transcribing again
        // costs a download of the whole video and a second bill for the same
        // words. One without timings is transcribed again to get them, and so
        // is one holding lines whisper invented.
        const stored = await this.storedTranscript(media.id, media.durationSeconds);
        const transcript = stored ?? (await this.transcribe(media, organizationId));
        const findingCount = await this.analyze(media, transcript, organizationId);
        await this.lookAtTheVideo(media.id, organizationId);
        // An analysis that had failed is now done; Cloudflare's own failure is
        // not ours to clear, and is refused before this runs.
        await this.prisma.inspectionMedia.updateMany({
          where: {
            id: media.id,
            processingStatus: MediaProcessingStatus.FAILED,
            failureCode: null,
          },
          data: { processingStatus: MediaProcessingStatus.READY },
        });
        // Before the completion is told, so a reviewer who sees it finished
        // never opens a comparison still counting the old findings.
        await this.refreshComparison(
          media.inspectionId,
          media.inspectionArea.inspection.inspectionType,
        );
        await this.event(media.id, REANALYSIS_COMPLETED_EVENT, { findingCount });
        // A new transcript leaves the room's report summary written from the
        // old one; see `RecordingSummaryService.afterRetranscription`. After
        // the completion is told: a summary call can take two minutes, and the
        // findings are what the reviewer is waiting on.
        if (!stored && this.recordingSummary)
          await this.recordingSummary.afterRetranscription(
            organizationId,
            media.inspectionId,
            media.inspectionAreaId,
          );
      } catch (error) {
        const message =
          error instanceof ApplicationError ? error.message : 'The analysis could not be run again.';
        this.logger.error(
          `Re-analysis failed for media ${media.id}`,
          error instanceof Error ? error.stack : String(error),
        );
        await this.event(media.id, REANALYSIS_FAILED_EVENT, { message });
      }
    } finally {
      this.inFlight.delete(mediaId);
    }
  }

  /**
   * The narration already stored for a recording, when it has its timings --
   * or, with `requireTimings: false`, whenever it was transcribed at all.
   */
  private async storedTranscript(
    mediaId: string,
    durationSeconds: number,
    { requireTimings = true }: { requireTimings?: boolean } = {},
  ) {
    const job = await this.prisma.transcriptionJob.findUnique({
      where: { inspectionMediaId: mediaId },
      select: {
        status: true,
        segments: {
          orderBy: { startSeconds: 'asc' },
          select: { startSeconds: true, endSeconds: true, text: true },
        },
      },
    });
    if (job?.status !== TranscriptionStatus.COMPLETED) return null;
    // Completed with no lines is a recording nobody spoke in: an answer, and
    // the same answer a second transcription would give. Timed or not, so a
    // re-run on a silent room does not pay to transcribe its silence again.
    if (!job.segments.length) return transcriptFrom([], durationSeconds);
    // Stored before invented lines were dropped (`invented-speech.ts`): the
    // stock lines are only what shows. The rest of what whisper made up over
    // that silence reads as real speech ("Rest in peace", on 2026-11-12), so
    // the whole recording is transcribed again rather than trimmed. That
    // transcription drops what it invents, so this happens once.
    if (job.segments.some((segment) => isInventedLine(segment.text))) return null;
    const transcript = transcriptFrom(transcriptLines(job.segments, durationSeconds), durationSeconds);
    return transcript.timed || !requireTimings ? transcript : null;
  }

  /**
   * Keep a move-out's comparison in step with findings that changed under it.
   *
   * Any comparison: none is approved by a person any more, so there is no
   * decision to protect (the office, 2026-10-07). A move-out with none yet gets
   * one when its review starts. Reading it would redraw it anyway
   * (`ComparisonService.current`); this only spares the next reader the wait.
   */
  private async refreshComparison(inspectionId: string, inspectionType: string) {
    if (inspectionType !== InspectionType.MOVE_OUT || !this.comparison) return;
    const existing = await this.prisma.inspectionComparison.findUnique({
      where: { moveOutInspectionId: inspectionId },
      select: { id: true },
    });
    if (!existing) return;
    await this.comparison.generate(inspectionId).catch((error) => {
      this.logger.warn(
        `Comparison refresh skipped for ${inspectionId}: ${
          error instanceof Error ? error.message : 'unknown error'
        }`,
      );
    });
  }

  /**
   * Transcribe a Cloudflare Stream recording without touching its bytes.
   *
   * Cloudflare renders a downloadable MP4 on request; that URL goes to Deepgram,
   * which fetches the media itself. A first request on a long walkthrough starts
   * the render and returns nothing, so this fails as retryable rather than
   * blocking a worker until it finishes — the normal processing retry brings it
   * back once the render is ready.
   *
   * Thumbnails and technician marker frames are not produced here: both are cut
   * from the video with ffmpeg, and doing that would mean downloading the whole
   * recording. Cloudflare supplies a thumbnail through the webhook; marker
   * frames are genuinely unavailable for Stream recordings for now.
   */
  private async transcribeStreamRecording(
    media: { id: string; streamUid: string | null; durationSeconds: number; organizationId: string },
    job: { id: string },
    deepgramKey: string,
  ) {
    if (!this.stream || !media.streamUid)
      throw new ApplicationError(
        503,
        'TRANSCRIPTION_SOURCE_UNAVAILABLE',
        'This recording has no Cloudflare video to transcribe.',
      );

    const mediaUrl = await this.stream.ensureDownloadUrl(media.streamUid);
    if (!mediaUrl)
      throw new ApplicationError(
        503,
        'TRANSCRIPTION_SOURCE_PREPARING',
        'Cloudflare is still preparing this recording for transcription.',
      );

    const result = await requestDeepgramTranscriptionFromUrl(
      deepgramKey,
      mediaUrl,
      media.durationSeconds,
    );
    const lines = transcriptLines(
      result.segments ?? [{ startSeconds: 0, endSeconds: media.durationSeconds, text: result.text }],
      media.durationSeconds,
    );
    await this.prisma.$transaction([
      this.prisma.transcriptSegment.deleteMany({ where: { transcriptionJobId: job.id } }),
      this.prisma.transcriptSegment.createMany({
        data: lines.map((line) => ({ transcriptionJobId: job.id, ...line })),
      }),
    ]);
    await this.prisma.transcriptionJob.update({
      where: { inspectionMediaId: media.id },
      data: { status: TranscriptionStatus.COMPLETED, language: null },
    });
    return transcriptFrom(lines, media.durationSeconds, result.text);
  }

  /**
   * Transcribe a Cloudflare Stream recording with OpenAI.
   *
   * OpenAI's transcription endpoint takes bytes rather than a URL, so the
   * recording is fetched once from a signed Cloudflare download URL and its
   * audio extracted locally — the same ffmpeg step the R2 path uses. Only the
   * audio is sent onward, which is a fraction of the video's size.
   */
  private async transcribeStreamRecordingWithOpenAi(
    media: { id: string; streamUid: string | null; durationSeconds: number; mimeType: string },
    job: { id: string },
    apiKey: string,
  ) {
    if (!this.stream || !media.streamUid)
      throw new ApplicationError(
        503,
        'TRANSCRIPTION_SOURCE_UNAVAILABLE',
        'This recording has no Cloudflare video to transcribe.',
      );
    const mediaUrl = await this.stream.ensureDownloadUrl(media.streamUid);
    if (!mediaUrl)
      throw new ApplicationError(
        503,
        'TRANSCRIPTION_SOURCE_PREPARING',
        'Cloudflare is still preparing this recording for transcription.',
      );

    const response = await fetch(mediaUrl);
    if (!response.ok)
      throw new ApplicationError(
        502,
        'TRANSCRIPTION_SOURCE_UNREACHABLE',
        `Could not download the recording from Cloudflare (${response.status}).`,
      );
    const video = Buffer.from(await response.arrayBuffer());
    const audio = await this.extractAudio(video, media.mimeType);
    const { text: transcript, segments } = await this.requestTranscription(apiKey, audio);

    // Real timings when the model gave them; one whole-recording segment only as
    // the honest fallback, which is what this path always used to store.
    const lines = transcriptLines(
      segments.length
        ? segments.map((segment) => ({
            startSeconds: segment.start,
            endSeconds: segment.end,
            text: segment.text,
          }))
        : [{ startSeconds: 0, endSeconds: media.durationSeconds, text: transcript }],
      media.durationSeconds,
    );
    await this.prisma.$transaction([
      this.prisma.transcriptSegment.deleteMany({ where: { transcriptionJobId: job.id } }),
      this.prisma.transcriptSegment.createMany({
        data: lines.map((line) => ({ transcriptionJobId: job.id, ...line })),
      }),
    ]);
    await this.prisma.transcriptionJob.update({
      where: { inspectionMediaId: media.id },
      data: { status: TranscriptionStatus.COMPLETED, language: null },
    });
    return transcriptFrom(lines, media.durationSeconds, transcript);
  }

  private async transcribe(
    media: {
      id: string;
      providerMediaId: string;
      // Exactly one of these is set. A bucket key means the recording is in R2
      // and its audio is extracted locally; a Stream uid means the bytes only
      // ever existed on the device and at Cloudflare, and the provider fetches
      // the media itself.
      storageKey: string | null;
      streamUid: string | null;
      mimeType: string;
      durationSeconds: number;
      organizationId: string;
      inspectionId: string;
      inspectionAreaId: string;
      technicianId: string;
      captureSummary: unknown;
      recordedAt: Date | null;
    },
    organizationId: string,
  ) {
    // Deepgram when the backend has a key, OpenAI otherwise.
    //
    // Resolved before anything else because the two need different credentials:
    // requiring an OpenAI key here is what made a Deepgram-only deployment
    // refuse to transcribe at all, with a message naming a provider it was not
    // going to use.
    const deepgramKey = deepgramApiKey();
    const configuration = deepgramKey
      ? null
      : await this.aiSettings.resolve(organizationId, AiProvider.OPENAI).catch(() => null);
    if (!deepgramKey && !configuration)
      throw new ApplicationError(
        503,
        'TRANSCRIPTION_NOT_CONFIGURED',
        'Video transcription needs either DEEPGRAM_API_KEY on the backend or an OpenAI API key in Settings → AI operations.',
      );
    const provider = deepgramKey ? 'deepgram' : 'openai';
    const job = await this.prisma.transcriptionJob.upsert({
      where: { inspectionMediaId: media.id },
      create: {
        inspectionMediaId: media.id,
        status: TranscriptionStatus.RUNNING,
        provider,
      },
      update: { status: TranscriptionStatus.RUNNING, provider },
    });
    // A Cloudflare Stream recording has no bucket object. Deepgram fetches the
    // media itself from a signed Cloudflare URL, so the bytes still never pass
    // through this backend — downloading a walkthrough here purely to forward
    // it would reintroduce the transfer the Stream migration removed.
    //
    // This path requires Deepgram for that reason: OpenAI's transcription
    // endpoint takes bytes, not a URL, so using it would mean proxying the
    // video after all.
    if (!media.storageKey) {
      // Before the transcript, and never in its way: the technician's marked
      // moments are their evidence whether or not the narration transcribes.
      await this.fileStreamMarkerFrames(media);
      if (deepgramKey) return this.transcribeStreamRecording(media, job, deepgramKey);
      /**
       * No Deepgram key: fetch the recording once and transcribe it with OpenAI.
       *
       * This used to throw, on the grounds that pulling the video back through
       * the backend is what Stream removed. That reasoning does not survive
       * contact with the rest of this method — the R2 branch below downloads
       * the whole video and extracts audio locally, and has always done so. The
       * transfer Stream eliminated is the per-viewer one: a reviewer streaming
       * segments through this process. A single server-side read at analysis
       * time is a different thing, happens once per recording, and never
       * touches a client.
       *
       * The practical effect of refusing was that a deployment with a perfectly
       * good OpenAI key produced no transcript, no summary and no findings for
       * every recording, and reported it as though the AI had simply found
       * nothing.
       */
      return this.transcribeStreamRecordingWithOpenAi(media, job, configuration!.apiKey);
    }

    try {
      const storageKey = media.storageKey;
      const video = await this.storage.get(storageKey);
      // Generated here because the video bytes are already in memory for audio
      // extraction; fetching them again just for a poster frame would be wasteful.
      await this.generateThumbnail(video, media.mimeType, storageKey);
      // Same bytes, same trip: stills the technician marked while recording.
      await this.extractMarkerFrames(video, media);
      const audio = await this.extractAudio(video, media.mimeType);
      const result = deepgramKey
        ? await requestDeepgramTranscription(deepgramKey, audio, media.durationSeconds)
        : await (async () => {
            // OpenAI returns timings now too, via whisper-1 and verbose_json, so
            // this path is no longer the untimed one. `segments: null` here used
            // to force the whole-recording fallback below even when timings
            // existed, which is half of why findings were all stamped 0:00.
            const openAi = await this.requestTranscription(configuration!.apiKey, audio);
            return {
              text: openAi.text,
              segments: openAi.segments.length
                ? openAi.segments.map((segment) => ({
                    startSeconds: segment.start,
                    endSeconds: segment.end,
                    text: segment.text,
                  }))
                : null,
              language: null,
            };
          })();
      const transcript = result.text;
      // Real per-utterance timings when the provider supplies them. The single
      // whole-recording segment below is the fallback, and it is why an AI
      // finding's timestamp used to be a guess — a reviewer seeking to it
      // landed at the start of the video every time.
      const lines = transcriptLines(
        result.segments ?? [{ startSeconds: 0, endSeconds: media.durationSeconds, text: transcript }],
        media.durationSeconds,
      );
      await this.prisma.$transaction([
        this.prisma.transcriptSegment.deleteMany({
          where: { transcriptionJobId: job.id },
        }),
        this.prisma.transcriptSegment.createMany({
          data: lines.map((line) => ({ transcriptionJobId: job.id, ...line })),
        }),
      ]);
      await this.prisma.transcriptionJob.update({
        where: { inspectionMediaId: media.id },
        // Language is auto-detected by the provider and not reliably reported;
        // never hardcode English — narrations may be in any language.
        data: { status: TranscriptionStatus.COMPLETED, language: null },
      });
      await this.aiSettings.recordUsage(
        organizationId,
        { provider: AiProvider.OPENAI, modelId: 'audio-transcription' },
        'VIDEO_TRANSCRIPTION',
        { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
        media.id,
      );
      return transcriptFrom(lines, media.durationSeconds, transcript);
    } catch (error) {
      await this.prisma.transcriptionJob.update({
        where: { inspectionMediaId: media.id },
        data: { status: TranscriptionStatus.FAILED },
      });
      throw error;
    }
  }

  /**
   * The moments a technician marked while recording, filed as photographs from
   * Cloudflare's frames (see `marker-frames`).
   *
   * Only for a Stream recording, whose bytes never reach this backend; a
   * bucket-backed one has its frames cut by `extractMarkerFrames` from the
   * bytes it already holds. Idempotent per moment, so a re-run or a retried
   * webhook files nothing twice, and best-effort per marker: one frame
   * Cloudflare will not render costs only that frame, never the transcript.
   */
  private async fileStreamMarkerFrames(media: {
    id: string;
    streamUid: string | null;
    durationSeconds: number;
    organizationId: string;
    inspectionId: string;
    inspectionAreaId: string;
    technicianId: string;
    captureSummary: unknown;
    recordedAt: Date | null;
  }) {
    const markers = readMarkers(media.captureSummary, media.durationSeconds);
    const customer = this.stream?.customerCode;
    if (!markers.length || !media.streamUid || !customer) return;
    let base: string;
    try {
      const { token } = this.stream!.signPlaybackToken(media.streamUid, MARKER_FRAME_TOKEN_TTL_SECONDS);
      base = `https://customer-${customer}.cloudflarestream.com/${token}/thumbnails/thumbnail.jpg`;
    } catch (error) {
      this.logger.warn(
        `Marker frames not filed for ${media.id}: ${error instanceof Error ? error.message : 'unknown error'}`,
      );
      return;
    }

    let filed = 0;
    for (const [index, marker] of markers.entries()) {
      const idempotencyKey = markerPhotoKey(media.id, marker.atMs);
      try {
        const existing = await this.prisma.inspectionPhoto.findUnique({
          where: { idempotencyKey },
          select: { id: true },
        });
        if (existing) continue;
        const bytes = await fetchStreamFrame(`${base}?time=${(marker.atMs / 1000).toFixed(3)}s&height=1080`);
        if (!bytes) continue;
        const storageKey = `organizations/${media.organizationId}/inspections/${media.inspectionId}/photos/${idempotencyKey}.jpg`;
        await this.storage.putBytes(storageKey, bytes, 'image/jpeg');
        await this.prisma.inspectionPhoto
          .create({
            data: {
              organizationId: media.organizationId,
              inspectionId: media.inspectionId,
              inspectionAreaId: media.inspectionAreaId,
              capturedById: media.technicianId,
              provider: this.storage.providerName(),
              storageKey,
              captureType: marker.captureType,
              sequenceNumber: index + 1,
              mimeType: 'image/jpeg',
              sizeBytes: bytes.byteLength,
              idempotencyKey,
              ...captureTimeForFrame(media, marker.atMs),
              metadata: {
                captureSource: 'VIDEO_FRAME_EXTRACTION',
                videoTimestampMs: marker.atMs,
                sourceMediaId: media.id,
              },
            },
          })
          .catch(async (error: unknown) => {
            await this.storage.delete(storageKey).catch(() => undefined);
            throw error;
          });
        filed += 1;
      } catch (error) {
        this.logger.warn(
          `Marker frame at ${marker.atMs}ms not filed for ${media.id}: ${
            error instanceof Error ? error.message : 'unknown error'
          }`,
        );
      }
    }
    if (filed) await this.event(media.id, 'FRAMES_EXTRACTED', { count: filed, source: 'cloudflare' });
  }

  /**
   * OpenAI's transcription endpoints cap uploads at 25 MB; a room video is
   * usually far larger, but its mono audio track is tiny. Extract it with
   * ffmpeg, falling back to the raw video only when it is small enough.
   */
  /**
   * Writes a poster frame beside the video so reviewers see a preview without
   * downloading it. Best-effort by design: a missing thumbnail degrades to a
   * blank poster, so no failure here may interrupt transcription or analysis.
   */
  /**
   * Cuts stills out of the video at the offsets the technician marked.
   *
   * Android cannot photograph while recording — expo-camera binds either the
   * image-capture or the video-capture use case, never both — so the shutter
   * records the moment instead of interrupting a walkthrough that is supposed
   * to be one continuous clockwise pass. The frames are recovered here.
   *
   * Best-effort in the same way the poster frame is: a marker that yields no
   * frame must never cost the technician their transcript or their findings.
   */
  private async extractMarkerFrames(
    video: Buffer,
    media: {
      id: string;
      providerMediaId: string;
      mimeType: string;
      durationSeconds: number;
      organizationId: string;
      inspectionId: string;
      inspectionAreaId: string;
      technicianId: string;
      captureSummary: unknown;
      recordedAt: Date | null;
    },
  ) {
    const markers = readFrameMarkers(media.captureSummary, media.durationSeconds);
    if (!markers.length) return;
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const ffmpegPath = require('ffmpeg-static') as string | null;
    if (!ffmpegPath) return;

    const directory = await mkdtemp(join(tmpdir(), 'txr-frames-'));
    const input = join(directory, media.mimeType === 'video/quicktime' ? 'input.mov' : 'input.mp4');
    try {
      await writeFile(input, video);
      let extracted = 0;
      for (const [index, atMs] of markers.entries()) {
        // Derived from the media and the offset, so re-processing the same
        // recording overwrites its own frames instead of duplicating them.
        const idempotencyKey = `${media.providerMediaId}-frame-${atMs}`;
        const existing = await this.prisma.inspectionPhoto.findUnique({
          where: { idempotencyKey },
          select: { id: true },
        });
        if (existing) continue;

        const output = join(directory, `frame-${atMs}.jpg`);
        await new Promise<void>((resolvePromise) => {
          const child = spawn(ffmpegPath, [
            '-y',
            // Before -i: seeks by keyframe, which is far cheaper than decoding
            // the whole clip and accurate enough for a walkthrough still.
            '-ss',
            (atMs / 1000).toFixed(3),
            '-i',
            input,
            '-frames:v',
            '1',
            '-q:v',
            '3',
            output,
          ]);
          child.on('error', () => resolvePromise());
          child.on('exit', () => resolvePromise());
        });

        // The written file decides, not the exit code. Seeking past the end of
        // a clip makes ffmpeg exit 0 having produced nothing, so trusting the
        // status would send a missing path to storage and abort the remaining
        // markers. `durationSeconds` is client-reported and can overstate the
        // real video, so this case is reachable in practice.
        const bytes = await stat(output).catch(() => null);
        if (!bytes?.size) continue;

        // Per marker, so one unwritable frame costs only its own still rather
        // than every later one in the same recording.
        try {
          const storageKey = `${media.organizationId}/${media.inspectionId}/${media.inspectionAreaId}/photos/${randomUUID()}.jpg`;
          await this.storage.putFromFile(storageKey, output, 'image/jpeg');
          await this.prisma.inspectionPhoto.create({
            data: {
              organizationId: media.organizationId,
              inspectionId: media.inspectionId,
              inspectionAreaId: media.inspectionAreaId,
              capturedById: media.technicianId,
              provider: this.storage.providerName(),
              storageKey,
              // The first marked frame stands in for the room overview; later
              // ones are context for whatever the technician was pointing at.
              captureType:
                index === 0 ? PhotoCaptureType.AREA_OVERVIEW : PhotoCaptureType.FINDING_CONTEXT,
              sequenceNumber: index + 1,
              mimeType: 'image/jpeg',
              sizeBytes: bytes.size,
              idempotencyKey,
              ...captureTimeForFrame(media, atMs),
              metadata: {
                captureSource: 'VIDEO_FRAME_EXTRACTION',
                videoTimestampMs: atMs,
                sourceMediaId: media.id,
              },
            },
          });
          extracted += 1;
        } catch (error) {
          this.logger.warn(
            `Frame at ${atMs}ms not stored for ${media.id}: ${
              error instanceof Error ? error.message : 'unknown error'
            }`,
          );
        }
      }
      if (extracted) await this.event(media.id, 'FRAMES_EXTRACTED', { count: extracted });
    } catch (error) {
      this.logger.warn(
        `Marker frame extraction skipped for ${media.id}: ${
          error instanceof Error ? error.message : 'unknown error'
        }`,
      );
    } finally {
      await rm(directory, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  private async generateThumbnail(video: Buffer, mimeType: string, storageKey: string) {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const ffmpegPath = require('ffmpeg-static') as string | null;
    if (!ffmpegPath) return;
    const directory = await mkdtemp(join(tmpdir(), 'txr-thumb-'));
    const input = join(directory, mimeType === 'video/quicktime' ? 'input.mov' : 'input.mp4');
    const output = join(directory, 'thumb.jpg');
    try {
      await writeFile(input, video);
      // Seek a second in to skip a black or blurry opening frame; clips shorter
      // than that fall back to the very first frame.
      const grab = (seekSeconds: number) =>
        new Promise<boolean>((resolvePromise) => {
          const child = spawn(ffmpegPath, [
            '-y',
            '-ss',
            String(seekSeconds),
            '-i',
            input,
            '-frames:v',
            '1',
            '-vf',
            'scale=640:-2',
            '-q:v',
            '3',
            output,
          ]);
          child.on('error', () => resolvePromise(false));
          child.on('exit', (code) => resolvePromise(code === 0));
        });
      if (!(await grab(1)) && !(await grab(0))) {
        this.logger.warn(`Thumbnail extraction failed for ${storageKey}`);
        return;
      }
      await this.storage.putFromFile(thumbnailKeyFor(storageKey), output, 'image/jpeg');
    } catch (error) {
      this.logger.warn(
        `Thumbnail generation skipped for ${storageKey}: ${
          error instanceof Error ? error.message : 'unknown error'
        }`,
      );
    } finally {
      await rm(directory, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  private async extractAudio(video: Buffer, mimeType: string) {
    const directory = await mkdtemp(join(tmpdir(), 'txr-media-'));
    const input = join(directory, mimeType === 'video/quicktime' ? 'input.mov' : 'input.mp4');
    const output = join(directory, 'audio.m4a');
    try {
      await writeFile(input, video);
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const ffmpegPath = require('ffmpeg-static') as string | null;
      if (ffmpegPath) {
        const succeeded = await new Promise<boolean>((resolvePromise) => {
          const child = spawn(ffmpegPath, [
            '-y',
            '-i',
            input,
            '-vn',
            '-ac',
            '1',
            '-b:a',
            '48k',
            output,
          ]);
          child.on('error', () => resolvePromise(false));
          child.on('exit', (code) => resolvePromise(code === 0));
        });
        if (succeeded)
          return { bytes: await readFile(output), name: 'audio.m4a', type: 'audio/mp4' };
        this.logger.warn('ffmpeg audio extraction failed; falling back to raw video upload');
      }
      if (video.byteLength > MAX_DIRECT_TRANSCRIPTION_BYTES)
        throw new ApplicationError(
          422,
          'TRANSCRIPTION_SOURCE_TOO_LARGE',
          'The recording is too large to transcribe directly and audio extraction failed.',
        );
      return {
        bytes: video,
        name: mimeType === 'video/quicktime' ? 'video.mov' : 'video.mp4',
        type: mimeType,
      };
    } finally {
      await rm(directory, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  private async requestTranscription(
    apiKey: string,
    audio: { bytes: Buffer; name: string; type: string },
  ) {
    // whisper-1 first, and deliberately so. It is the only OpenAI transcription
    // model that accepts response_format=verbose_json, which is the only way to
    // get per-utterance timings; gpt-4o-mini-transcribe returns text alone. That
    // left every finding stamped 0:00, because one 150-second segment is all the
    // analysis had to cite. Segment timings are worth more here than any margin
    // in raw text quality, now that correctness rests on the checklist answers.
    const models = [
      { id: 'whisper-1', format: 'verbose_json' },
      { id: 'gpt-4o-mini-transcribe', format: 'json' },
    ];
    let lastError: ApplicationError | null = null;
    for (const model of models) {
      const form = new FormData();
      form.append(
        'file',
        new Blob([new Uint8Array(audio.bytes)], { type: audio.type }),
        audio.name,
      );
      form.append('model', model.id);
      form.append('response_format', model.format);
      if (model.format === 'verbose_json') form.append('timestamp_granularities[]', 'segment');
      // No language parameter: let the model auto-detect (multilingual crews).
      form.append('prompt', TRANSCRIPTION_DOMAIN_HINT);
      const response = await fetch('https://api.openai.com/v1/audio/transcriptions', {
        method: 'POST',
        headers: { authorization: `Bearer ${apiKey}` },
        body: form,
      });
      const payload: unknown = await response.json().catch(() => null);
      if (response.ok) {
        // `segments` is optional: only the verbose_json model returns it, and the
        // caller falls back to a single whole-recording segment without it.
        const parsed = z
          .object({
            text: z.string(),
            segments: z
              .array(
                z.object({
                  start: z.number(),
                  end: z.number(),
                  text: z.string(),
                  no_speech_prob: z.number().nullish(),
                }),
              )
              .optional(),
          })
          .safeParse(payload);
        if (!parsed.success)
          throw new ApplicationError(
            502,
            'TRANSCRIPTION_FAILED',
            'The transcription provider returned an unreadable response.',
          );
        const segments = parsed.data.segments;
        if (!segments) return { text: withoutInventedSentences(parsed.data.text), segments: [] };
        // What whisper wrote over silence never reaches the narration. See
        // `invented-speech.ts`.
        const spoken = segments.filter(
          (segment) => !isLikelySilence(segment) && !isInventedLine(segment.text),
        );
        if (spoken.length < segments.length)
          this.logger.log({
            event: 'invented_transcript_lines_dropped',
            dropped: segments.length - spoken.length,
            kept: spoken.length,
          });
        // The text again from what was kept. Left as the model's full text, a
        // recording where every line was dropped would fall back to one
        // whole-recording line holding all of it.
        return {
          text: spoken.map((segment) => segment.text.trim()).join(' '),
          segments: spoken.map(({ start, end, text }) => ({ start, end, text })),
        };
      }
      const message =
        (payload as { error?: { message?: string } } | null)?.error?.message ?? 'unknown error';
      this.logger.warn(`Transcription with ${model.id} failed (HTTP ${response.status}): ${message}`);
      lastError = new ApplicationError(
        response.status === 401 || response.status === 403 ? 503 : 502,
        'TRANSCRIPTION_FAILED',
        response.status === 401 || response.status === 403
          ? 'The OpenAI credential was rejected during transcription. Verify it in Settings.'
          : 'The recording could not be transcribed. Retry from the uploads screen.',
      );
      // Only fall through to the next model when the model itself was refused.
      if (response.status !== 400 && response.status !== 404) break;
    }
    throw lastError ?? new ApplicationError(502, 'TRANSCRIPTION_FAILED', 'Transcription failed.');
  }

  private async analyze(
    media: {
      id: string;
      inspectionId: string;
      inspectionAreaId?: string | null;
      durationSeconds: number;
      inspectionArea: {
        propertyArea: {
          id: string;
          name: string;
          floor: { name: string } | null;
          baselineConditions: Array<{ conditionSummary: string; knownDefects: unknown }>;
        };
        inspection: { inspectionType: string; baselineInspectionId?: string | null };
      };
    },
    transcript: Transcript,
    organizationId: string,
  ) {
    const configuration = await this.aiSettings.resolve(organizationId);
    const guidance = (await this.guidance?.current(organizationId)) ?? null;
    const job = await this.prisma.aiAnalysisJob.create({
      data: {
        inspectionMediaId: media.id,
        status: AiAnalysisStatus.RUNNING,
        provider: configuration.provider.toLowerCase(),
        modelId: configuration.modelId,
        promptVersion: PROMPT_VERSION,
        schemaVersion: SCHEMA_VERSION,
        guidanceVersion: guidance?.version ?? null,
      },
    });
    try {
      const { items, usage } = await this.proposeFindings(
        media,
        transcript,
        organizationId,
        configuration,
        guidance?.text ?? null,
      );
      // Reprocessing replaces this recording's unreviewed suggestions instead
      // of stacking duplicates; human-reviewed findings are never touched. Only
      // the narration's own: what the AI spotted in the frames is the visual
      // review's to replace, and it may not run this time.
      await this.prisma.inspectionFinding.deleteMany({
        where: {
          inspectionMediaId: media.id,
          reviewStatus: FindingReviewStatus.PENDING_REVIEW,
          source: FindingSource.NARRATION,
        },
      });
      // The frames the AI filed under those findings go with them.
      if (media.inspectionAreaId)
        await removeOrphanedAiFrames(this.prisma, this.storage, media.inspectionAreaId).catch(() => 0);
      if (items.length)
        await this.prisma.inspectionFinding.createMany({
          data: items.map((finding) => ({
            inspectionId: media.inspectionId,
            propertyAreaId: media.inspectionArea.propertyArea.id,
            inspectionMediaId: media.id,
            aiAnalysisJobId: job.id,
            findingType: finding.findingType,
            category: finding.category,
            title: finding.title,
            description: finding.description,
            baselineCondition: finding.baselineCondition,
            comparisonResult: finding.comparisonResult,
            videoTimestampStart: Math.min(finding.videoTimestampStart, media.durationSeconds),
            videoTimestampEnd: Math.min(
              Math.max(finding.videoTimestampEnd, finding.videoTimestampStart),
              media.durationSeconds,
            ),
            severity: finding.severity,
            possibleResponsibility: finding.possibleResponsibility,
            confidence: finding.confidence,
            recommendedReview: finding.recommendedReview,
            // Human review is mandatory: AI output is never auto-approved.
            reviewStatus: FindingReviewStatus.PENDING_REVIEW,
          })),
        });
      await this.prisma.aiAnalysisJob.update({
        where: { id: job.id },
        data: { status: AiAnalysisStatus.COMPLETED },
      });
      await this.aiSettings.recordUsage(
        organizationId,
        configuration,
        'FINDING_ANALYSIS',
        usage,
        media.id,
      );
      return items.length;
    } catch (error) {
      await this.prisma.aiAnalysisJob
        .update({ where: { id: job.id }, data: { status: AiAnalysisStatus.FAILED } })
        .catch(() => undefined);
      throw error;
    }
  }

  /**
   * The findings the AI proposes for one recording, written nowhere.
   *
   * Shared by the analysis, which stores them, and the house-rules preview,
   * which only shows them: a preview that took a different path to its answer
   * would not show what the rules would actually do.
   */
  private async proposeFindings(
    media: {
      id: string;
      inspectionId: string;
      durationSeconds: number;
      inspectionArea: {
        propertyArea: {
          id: string;
          name: string;
          floor: { name: string } | null;
          baselineConditions: Array<{ conditionSummary: string; knownDefects: unknown }>;
        };
        inspection: { inspectionType: string; baselineInspectionId?: string | null };
      };
    },
    transcript: Transcript,
    organizationId: string,
    configuration: { provider: AiProvider; modelId: string; apiKey: string },
    houseRules: string | null,
    // A preview is judged against this recording's decisions, so it must not
    // be shown them: told the office rejected a finding, the model drops it,
    // and the draft rules look better than they are.
    { withDecisions = true }: { withDecisions?: boolean } = {},
  ): Promise<{ items: z.infer<typeof analysisResponseSchema>; usage: AiTokenUsage }> {
    if (transcript.text.trim().length < 5)
      // Nothing was said — record that as the summary without an AI call.
      return {
        items: [this.noNotableConditionSummary(media.inspectionArea.propertyArea.name)],
        usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
      };
    const [baseline, assessments, reviewed, lessons] = await Promise.all([
      this.baselineContext(media),
      this.checklistAssessments(media.id),
      withDecisions ? this.reviewedFindings(media.id) : Promise.resolve([]),
      this.guidance
        ? this.guidance.lessons(organizationId, media.inspectionArea.propertyArea.name, media.inspectionId)
        : Promise.resolve([]),
    ]);
    const prompt = this.analysisPrompt(media, transcript, baseline, assessments, reviewed, {
      houseRules,
      lessons,
    });
    const result =
      configuration.provider === AiProvider.ANTHROPIC
        ? await this.anthropicText(configuration.apiKey, configuration.modelId, prompt)
        : await this.openAiText(configuration.apiKey, configuration.modelId, prompt);
    const parsed = analysisResponseSchema.safeParse(JSON.parse(extractJsonArray(result.text)));
    if (!parsed.success)
      throw new ApplicationError(
        422,
        'INVALID_AI_FINDINGS',
        'The AI findings did not pass validation and were discarded.',
      );
    const roomName = media.inspectionArea.propertyArea.name;
    const [summary, ...findings] = this.ensureSummaryFirst(parsed.data, roomName);
    const kept = withoutChecklistEchoes(findings, assessments, roomName);
    if (kept.length < findings.length)
      this.logger.log({
        event: 'checklist_echoes_dropped',
        mediaId: media.id,
        dropped: findings.length - kept.length,
        kept: kept.length,
      });
    return {
      items: [summary, ...kept].map((item) =>
        withoutUnfoundedTenantLean(
          item,
          media.inspectionArea.inspection.inspectionType === InspectionType.MOVE_OUT &&
            !baseline.established,
        ),
      ),
      usage: result.usage,
    };
  }

  /**
   * What draft house rules would make of one recording, stored nowhere.
   *
   * For the office to try a change to the rules before saving it, on a
   * recording whose findings it has already decided, so the draft's answer can
   * be read against those decisions. Uses the narration already stored: a
   * preview should cost one analysis call, not a transcription.
   */
  async previewAnalysis(
    mediaId: string,
    organizationId: string,
    houseRules: string,
    // How the usage is recorded: one trial, or one recording of a test-set run.
    operation: 'GUIDANCE_PREVIEW' | 'AI_EVALUATION' = 'GUIDANCE_PREVIEW',
  ) {
    const media = await this.loadMedia(mediaId, organizationId);
    if (!media)
      throw new ApplicationError(404, 'INSPECTION_MEDIA_NOT_FOUND', 'Recording was not found.');
    const transcript = await this.anyStoredTranscript(media.id, media.durationSeconds);
    if (!transcript)
      throw new ApplicationError(
        409,
        'NO_STORED_NARRATION',
        'This recording has no stored narration yet. Run the AI on it first.',
      );
    const configuration = await this.aiSettings.resolve(organizationId);
    const { items, usage } = await this.proposeFindings(
      media,
      transcript,
      organizationId,
      configuration,
      houseRules.trim() || null,
      { withDecisions: false },
    );
    await this.aiSettings.recordUsage(organizationId, configuration, operation, usage, media.id);
    return { items, usage, modelId: configuration.modelId };
  }

  /** The stored narration, timed or not: a preview can read either. */
  private async anyStoredTranscript(mediaId: string, durationSeconds: number) {
    const job = await this.prisma.transcriptionJob.findUnique({
      where: { inspectionMediaId: mediaId },
      select: {
        status: true,
        segments: {
          orderBy: { startSeconds: 'asc' },
          select: { startSeconds: true, endSeconds: true, text: true },
        },
      },
    });
    if (job?.status !== TranscriptionStatus.COMPLETED || !job.segments.length) return null;
    return transcriptFrom(transcriptLines(job.segments, durationSeconds), durationSeconds);
  }

  /**
   * What the move-in recorded about this room.
   *
   * A move-out reads the same move-in, and the same room in it, as the
   * comparison: `ComparisonService.baselineAreaFor`. It used to read the link
   * written when the move-out was created, which the comparison deliberately
   * does not trust, and the two disagreed in the worst direction. On 5819
   * Flower Gate Dr (2026-10-01) the link was empty, every finding said there was
   * no baseline, and the entrance floor came back as possible new damage leaning
   * toward the tenant, while the comparison was reading a move-in whose
   * checklist had that floor damaged already.
   *
   * The move-in's checklist answers and notes come first. They are all an
   * imported move-in has: the Inspect & Cloud importer writes no findings.
   * Other inspection types keep the creation-time link. The legacy
   * building-level baseline is the fallback for both.
   */
  private async baselineContext(media: {
    inspectionId: string;
    inspectionArea: {
      propertyArea: {
        id: string;
        baselineConditions: Array<{ conditionSummary: string; knownDefects: unknown }>;
      };
      inspection: { inspectionType: string; baselineInspectionId?: string | null };
    };
  }): Promise<Baseline> {
    const propertyAreaId = media.inspectionArea.propertyArea.id;
    const moveOut = media.inspectionArea.inspection.inspectionType === InspectionType.MOVE_OUT;
    if (moveOut && this.comparison) {
      const baseline = await this.comparison.baselineAreaFor(media.inspectionId, propertyAreaId);
      if (baseline?.area) {
        const text = await this.moveInRecord(
          baseline.inspectionId,
          baseline.area.propertyAreaId,
          `Move-in inspection of ${baseline.scheduledAt.toISOString().slice(0, 10)}, ${baseline.area.name}.`,
        );
        if (text) return { text, established: true };
      }
    } else {
      const baselineInspectionId = media.inspectionArea.inspection.baselineInspectionId;
      if (baselineInspectionId) {
        const text = await this.moveInRecord(baselineInspectionId, propertyAreaId, null);
        if (text) return { text, established: true };
      }
    }
    const legacy = media.inspectionArea.propertyArea.baselineConditions[0];
    return legacy
      ? {
          text: `- ${legacy.conditionSummary} Known defects: ${JSON.stringify(legacy.knownDefects)}`,
          established: true,
        }
      : { text: null, established: false };
  }

  /**
   * One room of a move-in as text: its checklist answers with the technician's
   * notes, then its summary and approved findings. Null when it recorded nothing,
   * which is no more a baseline than having no move-in.
   */
  private async moveInRecord(inspectionId: string, propertyAreaId: string, heading: string | null) {
    const [answers, findings] = await Promise.all([
      this.prisma.inspectionAreaChecklistResponse.findMany({
        where: {
          inspectionArea: { inspectionId, propertyAreaId },
          OR: [
            { isClean: { not: null } },
            { isUndamaged: { not: null } },
            { isWorking: { not: null } },
            { comment: { not: null } },
          ],
        },
        orderBy: { checklistItem: { sortOrder: 'asc' } },
        select: {
          isClean: true,
          isUndamaged: true,
          isWorking: true,
          comment: true,
          checklistItem: { select: { label: true } },
        },
      }),
      this.prisma.inspectionFinding.findMany({
        where: {
          inspectionId,
          propertyAreaId,
          OR: [{ ...ROOM_SUMMARY_WHERE }, { reviewStatus: FindingReviewStatus.APPROVED }],
        },
        orderBy: { createdAt: 'desc' },
        take: 10,
        select: { title: true, description: true, findingType: true },
      }),
    ]);
    if (!answers.length && !findings.length) return null;
    return [
      ...(heading ? [heading] : []),
      ...(answers.length
        ? [
            'Recorded at move-in, item by item:',
            ...answers.map(
              (answer) =>
                `- ${answer.checklistItem.label}: ${describeAnswer(answer)}${
                  answer.comment ? ` — move-in note: ${answer.comment}` : ''
                }`,
            ),
          ]
        : []),
      ...(findings.length
        ? [
            'Move-in findings:',
            ...findings.map((row) => `- [${row.findingType}] ${row.title}: ${row.description}`),
          ]
        : []),
    ].join('\n');
  }

  /**
   * Findings on this recording that a person has already decided.
   *
   * A re-run keeps them, since a human decision is never replaced, so the
   * model is told about them rather than raising each one again beside its
   * reviewed twin. A rejection is the office saying the finding was wrong.
   */
  private reviewedFindings(mediaId: string) {
    return this.prisma.inspectionFinding.findMany({
      where: {
        inspectionMediaId: mediaId,
        reviewStatus: { not: FindingReviewStatus.PENDING_REVIEW },
        NOT: { ...ROOM_SUMMARY_WHERE },
      },
      orderBy: { createdAt: 'asc' },
      select: { title: true, description: true, reviewStatus: true },
    });
  }

  /**
   * What the technician actually recorded, item by item.
   *
   * This is ground truth in a way the transcript is not. The answers are taps on
   * three explicit axes, stored as booleans; the transcript is speech run through
   * a recogniser that can drop a syllable and invert the meaning. A real
   * walkthrough produced "doors and locks, they are clean and damaged" from a
   * technician who had tapped undamaged, and three findings asserted damage that
   * nobody reported.
   *
   * Each answer also carries the second of the recording it was given at, which
   * is a far better anchor for a finding's timestamp than anything inferable
   * from narration.
   */
  private async checklistAssessments(mediaId: string) {
    const media = await this.prisma.inspectionMedia.findUnique({
      where: { id: mediaId },
      select: { inspectionAreaId: true },
    });
    if (!media) return [];
    const responses = await this.prisma.inspectionAreaChecklistResponse.findMany({
      where: {
        inspectionAreaId: media.inspectionAreaId,
        // An item nobody answered says nothing, and presenting it as a blank row
        // invites the model to treat "unanswered" as "nothing wrong".
        OR: [
          { isClean: { not: null } },
          { isUndamaged: { not: null } },
          { isWorking: { not: null } },
        ],
      },
      select: {
        isClean: true,
        isUndamaged: true,
        isWorking: true,
        comment: true,
        videoTimestampSeconds: true,
        // What a finding that only says the answer back is recognised by.
        checklistItem: { select: { label: true, keywords: true } },
      },
      orderBy: { videoTimestampSeconds: 'asc' },
    });
    return responses.map((response) => ({
      label: response.checklistItem.label,
      keywords: response.checklistItem.keywords ?? [],
      isClean: response.isClean,
      isUndamaged: response.isUndamaged,
      isWorking: response.isWorking,
      comment: response.comment,
      videoTimestampSeconds: response.videoTimestampSeconds,
    }));
  }

  private analysisPrompt(
    media: {
      durationSeconds: number;
      inspectionArea: {
        propertyArea: {
          name: string;
          floor: { name: string } | null;
          baselineConditions: Array<{ conditionSummary: string; knownDefects: unknown }>;
        };
        inspection: { inspectionType: string; baselineInspectionId?: string | null };
      };
    },
    transcript: Transcript,
    baseline: Baseline,
    assessments: Array<{
      label: string;
      isClean: boolean | null;
      isUndamaged: boolean | null;
      isWorking: boolean | null;
      comment: string | null;
      videoTimestampSeconds: number | null;
    }> = [],
    reviewed: Array<{ title: string; description: string; reviewStatus: string }> = [],
    teaching: { houseRules: string | null; lessons: string[] } = { houseRules: null, lessons: [] },
  ) {
    const area = media.inspectionArea.propertyArea;
    const assessmentLines = assessments.map((item) => {
      const at =
        item.videoTimestampSeconds === null ? '' : ` [at ${item.videoTimestampSeconds}s]`;
      const note = item.comment ? ` — technician note: ${item.comment}` : '';
      return `- ${item.label}: ${describeAnswer(item)}${at}${note}`;
    });
    const isMoveIn = media.inspectionArea.inspection.inspectionType === 'MOVE_IN';
    const isMoveOut = media.inspectionArea.inspection.inspectionType === 'MOVE_OUT';
    const baselineLines = isMoveIn
      ? [
          'This is a MOVE-IN inspection: what you extract becomes the baseline every future inspection of this room is compared against. Document the observed condition thoroughly.',
        ]
      : baseline.established
        ? [
            'Move-in baseline for this room:',
            '<baseline>',
            baseline.text ?? '',
            '</baseline>',
            ...(isMoveOut
              ? [
                  'Rules for using the move-in baseline:',
                  '- A condition the move-in already recorded is pre-existing: an item it marked DAMAGED, NOT working',
                  '  or NOT clean, a move-in note about it, or a move-in finding about the same thing. Report it as',
                  '  findingType EXISTING_CONDITION with comparisonResult EXISTING_CONDITION, put what the move-in',
                  '  recorded in baselineCondition, and use possibleResponsibility UNDETERMINED — unless the move-out',
                  '  evidence shows it is clearly worse than recorded; then say exactly what changed.',
                  '- Only a condition the move-in recorded as clean, undamaged and working can be POSSIBLE_NEW_DAMAGE.',
                  '- When the move-in did not record the item at all, say so in baselineCondition and use',
                  '  comparisonResult INSUFFICIENT_DATA: nothing shows whether it is new.',
                ]
              : []),
          ]
        : isMoveOut
          ? [
              'No move-in baseline is documented for this room, so nothing here can tell new damage from old.',
              'Use comparisonResult INSUFFICIENT_DATA for every finding, leave baselineCondition empty, and never',
              'use possibleResponsibility TENANT_REVIEW_REQUIRED.',
            ]
          : ['No move-in baseline is documented for this room.'];
    return [
      'You review property-inspection narrations for TexasRenters.',
      `Room: ${area.name}${area.floor ? ` (${area.floor.name})` : ''}.`,
      `Inspection type: ${media.inspectionArea.inspection.inspectionType}.`,
      `Video duration: ${media.durationSeconds} seconds.`,
      ...houseRulesLines(teaching.houseRules),
      ...baselineLines,
      // Placed before the transcript on purpose: the model reads the facts it
      // must not contradict before it reads the prose it may misread.
      ...(assessmentLines.length
        ? [
            'The technician recorded the following assessment for each checklist item.',
            'These are explicit recorded answers, not speech, and they are AUTHORITATIVE.',
            '<assessment>',
            ...assessmentLines,
            '</assessment>',
            'Rules for using the assessment:',
            '- Never report damage for an item recorded as undamaged, however the transcript reads.',
            '  Speech recognition drops the "un-" in "undamaged" often enough that the transcript',
            '  can assert the exact opposite of what the technician recorded. The assessment wins.',
            '- The same applies to clean and working.',
            '- Raise a finding for an item only when the assessment marks it NOT clean, DAMAGED or',
            '  NOT working and the narration says what is wrong with it, or when the narration',
            '  describes a problem the checklist has no item for. The mark alone is not a finding.',
            '- When an item is "not assessed", the narration is the only evidence; say so in',
            '  recommendedReview rather than assuming a condition.',
            '- If the transcript and the assessment disagree, follow the assessment and note the',
            '  discrepancy in recommendedReview so a human can check the recording.',
          ]
        : []),
      ...(reviewed.length
        ? [
            'The office has already reviewed these findings from this recording. They are kept as decided.',
            'Do not report any of them again, and do not raise a rejected one in other words.',
            '<reviewed>',
            ...reviewed.map(
              (finding) =>
                `- ${finding.reviewStatus === 'REJECTED' ? 'REJECTED' : 'ALREADY RECORDED'}: ${finding.title} — ${finding.description}`,
            ),
            '</reviewed>',
          ]
        : []),
      ...(teaching.lessons.length
        ? [
            'How the office recently decided AI findings like these, in other inspections. Learn from',
            'them: do not raise what it rejected for the same reason, write findings the way it corrected them,',
            'and listen for what reviewers had to add because the analysis missed it.',
            '<lessons>',
            ...teaching.lessons,
            '</lessons>',
          ]
        : []),
      transcript.timed
        ? 'Technician narration transcript follows between <transcript> tags, one line per utterance. Each line starts with the seconds of the recording it was spoken in, as [start-end s].'
        : 'Technician narration transcript follows between <transcript> tags. It carries no timings.',
      'The narration may be in any language, mixed languages, or heavily accented English —',
      'interpret it faithfully and write every output field in clear English.',
      `<transcript>\n${formatTranscript(transcript)}\n</transcript>`,
      'Return a JSON array only (no prose).',
      `The FIRST item must always be a room summary: findingType NO_CHANGE, category "Room condition", title "${ROOM_SUMMARY_TITLE}",`,
      'description = a 2-4 sentence English summary of the narrated room condition,',
      'comparisonResult NO_MATERIAL_CHANGE (or INSUFFICIENT_DATA when the narration is unclear), severity LOW, possibleResponsibility UNDETERMINED.',
      'After the summary, add one item per damage or maintenance issue the narration supports — none if none were narrated.',
      // The office (2026-10-06): findings read alike and said little --
      // "Flooring and transition piece require replacement review", its
      // description the title again, its advice "compare the move-in and
      // move-out" -- and problems the technician named were missing.
      'Be thorough and specific:',
      '- Report EVERY problem the technician names, minor ones included (a nail hole, a missing outlet',
      '  cover, a burnt-out bulb, a loose towel bar). Do not drop one because it is small.',
      '  The rules above still decide what counts: never one the assessment contradicts or the office decided.',
      // 2026-10-07: 10830 Harston Dr had 227 findings, most of them a checklist
      // answer said back -- "Walls and ceilings: not clean", "the narration
      // does not identify ..." -- which the report already prints as an N.
      '- A checklist answer on its own is not a finding: the report already shows it. Never raise one that',
      '  only repeats it ("Walls: not clean", "Lights: recorded damage", "the narration does not say which").',
      '  For an item the checklist marks, raise a finding only when the narration says what is wrong with it.',
      '- One item per problem on one thing. Never join two things in one finding ("flooring and transition',
      '  piece"): the floor and the transition strip are two findings, each with its own times.',
      // The report prints the title as the comment beside the checklist row
      // (2026-10-07: "keep it short and simple, and precise").
      '- title: the thing and what is wrong with it, in plain words, at most eight words, e.g.',
      '  "Carpet: dark stain by the closet door" or "Transition strip missing at kitchen doorway". It is',
      '  printed on the report as the comment beside the checklist item. Never a vague title such as',
      '  "Flooring issue", "Wall condition" or "requires replacement review".',
      '- description: one or two sentences saying what the title does not — exactly where in the room, how',
      '  big or how many, what it looks like, and what the technician said about it. Do not repeat the title,',
      '  do not tell the reviewer what to do, and leave the move-in to baselineCondition.',
      '- recommendedReview: an empty string unless the evidence leaves something particular to check, said',
      '  precisely (e.g. "The checklist has the wall undamaged but the technician says two holes at 1:42").',
      '  Never generic advice such as "compare the move-in and move-out" or "review the video".',
      'Each item: findingType (POSSIBLE_NEW_DAMAGE|EXISTING_CONDITION|MAINTENANCE|NO_CHANGE),',
      'category (short noun, e.g. Walls, Plumbing), title, description,',
      'baselineCondition (what the baseline says about this item, or empty string),',
      'comparisonResult (EXISTING_CONDITION|POSSIBLE_NEW_DAMAGE|NO_MATERIAL_CHANGE|NORMAL_WEAR|OWNER_MAINTENANCE|MISSING_EVIDENCE|INSUFFICIENT_DATA),',
      // Findings used to come back stamped 0:00, or at evenly spaced guesses: the
      // transcript reached the model as one untimed block, so there was nothing
      // to cite. Its lines now carry their seconds, and a reviewer jumps straight
      // to the moment the technician talks about the problem.
      'videoTimestampStart and videoTimestampEnd (integer seconds within the duration): the stretch of the',
      '  recording where a reviewer can see what the finding is about. Take them from the transcript lines',
      // Not "for a checklist item nobody talks about": since prompt 8 there is
      // no finding for one, and the line still read as an invitation to file it.
      '  in which the technician talks about it — the first such line\'s start to the last one\'s end. When',
      '  no line carries a time, use its checklist item\'s [at Ns] time and a few seconds after. Never estimate',
      '  a time: when neither the transcript nor an [at Ns] gives one, use 0 for both,',
      'severity (LOW|MEDIUM|HIGH), possibleResponsibility (TENANT_REVIEW_REQUIRED|OWNER_REVIEW_REQUIRED|UNDETERMINED),',
      'confidence (0-1), recommendedReview (as above; usually an empty string).',
      'Findings are suggestions for human review; never state conclusions about charges or fault.',
    ].join('\n');
  }

  /** Guarantees exactly one summary row, always first. */
  private ensureSummaryFirst(
    items: z.infer<typeof analysisResponseSchema>,
    roomName: string,
  ): z.infer<typeof analysisResponseSchema> {
    const isSummary = (item: z.infer<typeof findingItemSchema>) =>
      item.findingType === 'NO_CHANGE' && item.title.trim().toLowerCase() === ROOM_SUMMARY_TITLE.toLowerCase();
    const summaries = items.filter(isSummary).map((item) => ({ ...item, title: ROOM_SUMMARY_TITLE }));
    const defects = items.filter((item) => !isSummary(item));
    return [summaries[0] ?? this.noNotableConditionSummary(roomName), ...defects];
  }

  private async anthropicText(apiKey: string, modelId: string, prompt: string) {
    const response = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: modelId,
        max_tokens: 4_000,
        messages: [{ role: 'user', content: prompt }],
      }),
      signal: AbortSignal.timeout(ANALYSIS_TIMEOUT_MS),
    });
    const payload: unknown = await response.json().catch(() => null);
    if (!response.ok) throw this.analysisProviderError(response.status, payload);
    const parsed = anthropicTextSchema.parse(payload);
    const inputTokens = parsed.usage?.input_tokens ?? 0;
    const outputTokens = parsed.usage?.output_tokens ?? 0;
    return {
      text: parsed.content
        .filter((item) => item.type === 'text')
        .map((item) => item.text || '')
        .join('\n'),
      usage: { inputTokens, outputTokens, totalTokens: inputTokens + outputTokens },
    };
  }

  private async openAiText(apiKey: string, modelId: string, prompt: string) {
    const response = await fetch('https://api.openai.com/v1/responses', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({
        model: modelId,
        max_output_tokens: 8_000,
        reasoning: { effort: 'low' },
        input: [{ role: 'user', content: [{ type: 'input_text', text: prompt }] }],
      }),
      signal: AbortSignal.timeout(ANALYSIS_TIMEOUT_MS),
    });
    const payload: unknown = await response.json().catch(() => null);
    if (!response.ok) throw this.analysisProviderError(response.status, payload);
    const parsed = openAiTextSchema.parse(payload);
    return {
      text: parsed.output
        .flatMap((item) => item.content ?? [])
        .filter((item) => item.type === 'output_text')
        .map((item) => item.text || '')
        .join('\n'),
      usage: {
        inputTokens: parsed.usage?.input_tokens ?? 0,
        outputTokens: parsed.usage?.output_tokens ?? 0,
        totalTokens: parsed.usage?.total_tokens ?? 0,
      },
    };
  }

  private analysisProviderError(status: number, payload: unknown) {
    const message =
      (payload as { error?: { message?: string } } | null)?.error?.message ?? 'unknown error';
    this.logger.warn(`Finding analysis rejected (HTTP ${status}): ${message}`);
    if ((status === 400 || status === 402) && /credit|billing|balance|quota/i.test(message))
      return new ApplicationError(
        402,
        'AI_CREDITS_REQUIRED',
        'The AI provider account has no remaining credits. Add credits or switch providers in Settings.',
      );
    if (status === 401 || status === 403)
      return new ApplicationError(
        503,
        'AI_AUTHENTICATION_FAILED',
        'The AI credential was rejected. Verify the provider configuration in Settings.',
      );
    return new ApplicationError(
      502,
      'AI_ANALYSIS_FAILED',
      'The AI analysis provider rejected this request. Retry from the uploads screen.',
    );
  }

  private noNotableConditionSummary(roomName: string): z.infer<typeof findingItemSchema> {
    return {
      findingType: 'NO_CHANGE',
      category: 'Room condition',
      title: ROOM_SUMMARY_TITLE,
      description: `No specific damage or maintenance concern was identified in the ${roomName} narration.`,
      baselineCondition: '',
      comparisonResult: 'INSUFFICIENT_DATA',
      videoTimestampStart: 0,
      videoTimestampEnd: 0,
      severity: 'LOW',
      possibleResponsibility: 'UNDETERMINED',
      confidence: 0.5,
      recommendedReview: 'Review the room video and transcript to confirm the recorded condition.',
    };
  }

  /** Move a fully processed inspection from PROCESSING to REVIEW_REQUIRED. */
  async advanceInspection(inspectionId: string) {
    const [inspection, unfinished] = await Promise.all([
      this.prisma.inspection.findUnique({
        where: { id: inspectionId },
        select: { status: true, inspectionType: true, organizationId: true },
      }),
      this.prisma.inspectionMedia.count({
        where: {
          inspectionId,
          // One the office took off is not waited for.
          ...LIVE_RECORDING,
          processingStatus: {
            in: [MediaProcessingStatus.PENDING, MediaProcessingStatus.PROCESSING],
          },
        },
      }),
    ]);
    // Technician submission (TECHNICIAN_SUBMITTED) or a legacy PROCESSING state
    // both mean "submitted, awaiting processing"; either advances to review once
    // every recording has finished processing.
    const advanceable: InspectionStatus[] = [
      InspectionStatus.TECHNICIAN_SUBMITTED,
      InspectionStatus.PROCESSING,
    ];
    if (inspection && advanceable.includes(inspection.status) && unfinished === 0) {
      // The status is re-checked in the WHERE clause, not just above it. The
      // read is not in a transaction, so an administrator's reopen can commit
      // in between — an unconditional update would then drag the inspection
      // back to REVIEW_REQUIRED behind the admin's back, out of the technician
      // queue they had just returned it to. updateMany because update() throws
      // when its where matches nothing, and losing this race is expected.
      const { count } = await this.prisma.inspection.updateMany({
        where: { id: inspectionId, status: { in: advanceable } },
        data: { status: InspectionStatus.REVIEW_REQUIRED },
      });
      if (count === 0) return;
      await this.afterReviewStarts(inspection.organizationId, inspectionId, inspection.inspectionType);
    }
  }

  /** What a submitted inspection is given once its recordings are in: run as it reaches review. */
  private async afterReviewStarts(organizationId: string, inspectionId: string, inspectionType: InspectionType) {
    // Every recording is transcribed: fill the condition rows the technician
    // did not tick from what they said (2026-10-07). In the background, and
    // never over a person's answer; see ChecklistPrefillService.
    if (this.checklistPrefill) await this.checklistPrefill.afterSubmission(organizationId, inspectionId);
    // And the report's summary of each room's recordings, also in the
    // background; until it lands the report prints the narration verbatim.
    if (this.recordingSummary) await this.recordingSummary.afterSubmission(organizationId, inspectionId);
    // Now that move-out findings are ready, draft the move-in vs move-out
    // comparison (spec §12). Best-effort: a failure never blocks review.
    if (inspectionType === InspectionType.MOVE_OUT && this.comparison)
      await this.comparison.generate(inspectionId).catch((error) => {
        this.logger.warn(
          `Comparison generation skipped for ${inspectionId}: ${
            error instanceof Error ? error.message : 'unknown error'
          }`,
        );
      });
  }

  /**
   * One recording processed: move its inspection on, and catch its room up if
   * the inspection had already moved on without it (2026-11-14).
   *
   * A video can land after review started: sent after End job, after the wait
   * for it ran out, or analysed again after a failure. Review's summary and
   * checklist pre-fill ran once, for the rooms there then, so this room gets
   * its own -- and a move-out's comparison is drawn again with it. Never throws.
   */
  private async afterVideoProcessed(organizationId: string, inspectionId: string, inspectionAreaId: string) {
    try {
      const before = await this.prisma.inspection.findUnique({
        where: { id: inspectionId },
        select: { status: true, inspectionType: true },
      });
      await this.advanceInspection(inspectionId);
      const late =
        before &&
        before.status !== InspectionStatus.IN_PROGRESS &&
        before.status !== InspectionStatus.SCHEDULED &&
        before.status !== InspectionStatus.TECHNICIAN_SUBMITTED &&
        before.status !== InspectionStatus.PROCESSING &&
        before.status !== InspectionStatus.CANCELLED;
      if (late) {
        await this.recordingSummary?.afterLateVideo(organizationId, inspectionId, inspectionAreaId);
        await this.checklistPrefill?.afterLateVideo(organizationId, inspectionId, inspectionAreaId);
        await this.refreshComparison(inspectionId, before.inspectionType);
      }
      await this.settleWhenNothingAwaited(organizationId, inspectionId);
    } catch (error) {
      this.logger.warn(
        `After processing ${inspectionId}: ${error instanceof Error ? error.message : 'unknown error'}`,
      );
    }
  }

  /** Whether the five-minute retry will run a failed recording again (`InspectionVideoService.retryFailedAnalysis`). */
  private async retryComes(media: { id: string; readyAt: Date | null }) {
    if (media.readyAt === null) return false;
    const failures = await this.prisma.mediaProcessingEvent.count({
      where: { inspectionMediaId: media.id, eventType: PROCESSING_FAILED_EVENT },
    });
    return failures < MAX_ANALYSIS_ATTEMPTS;
  }

  /**
   * A recording nothing will process: its inspection no longer waits on it
   * (2026-11-14) -- Cloudflare could not encode it, or its analysis failed for
   * the last time. Never throws.
   */
  async afterVideoGivenUp(organizationId: string, inspectionId: string) {
    try {
      await this.advanceInspection(inspectionId);
      await this.settleWhenNothingAwaited(organizationId, inspectionId);
    } catch (error) {
      this.logger.warn(
        `After giving up a recording of ${inspectionId}: ${error instanceof Error ? error.message : 'unknown error'}`,
      );
    }
  }

  /**
   * A recording the office took off (2026-12-15): what was drawn from it is
   * drawn again without it. The room's summary and the AI's checklist answers
   * are written again from the room's other recordings -- one billed call each,
   * once per removal -- and only when one is left to read; with none, the
   * stored summary no longer matches the room's recordings and stops printing
   * by itself. A move-out's comparison is drawn again. An inspection that was
   * waiting on this recording no longer is. Never throws.
   */
  async afterRecordingRemoved(organizationId: string, inspectionId: string, inspectionAreaId: string) {
    try {
      const [inspection, left] = await Promise.all([
        this.prisma.inspection.findUnique({ where: { id: inspectionId }, select: { status: true, inspectionType: true } }),
        this.prisma.inspectionMedia.count({
          where: { inspectionAreaId, ...LIVE_RECORDING, processingStatus: MediaProcessingStatus.READY },
        }),
      ]);
      if (!inspection) return;
      const reviewed =
        inspection.status !== InspectionStatus.IN_PROGRESS &&
        inspection.status !== InspectionStatus.SCHEDULED &&
        inspection.status !== InspectionStatus.CANCELLED;
      if (reviewed && left) {
        await this.recordingSummary?.afterLateVideo(organizationId, inspectionId, inspectionAreaId);
        await this.checklistPrefill?.afterLateVideo(organizationId, inspectionId, inspectionAreaId);
      }
      if (reviewed) await this.refreshComparison(inspectionId, inspection.inspectionType);
      await this.advanceInspection(inspectionId);
      await this.settleWhenNothingAwaited(organizationId, inspectionId);
    } catch (error) {
      this.logger.warn(
        `After removing a recording of ${inspectionId}: ${error instanceof Error ? error.message : 'unknown error'}`,
      );
    }
  }

  /** Settles the wait for late videos once none is still on its way or being analysed. */
  private async settleWhenNothingAwaited(organizationId: string, inspectionId: string) {
    const [inspection, unfinished] = await Promise.all([
      this.prisma.inspection.findUnique({ where: { id: inspectionId }, select: { lateVideosUntil: true } }),
      this.prisma.inspectionMedia.count({
        where: {
          inspectionId,
          ...LIVE_RECORDING,
          processingStatus: { in: [MediaProcessingStatus.PENDING, MediaProcessingStatus.PROCESSING] },
        },
      }),
    ]);
    if (inspection?.lateVideosUntil && unfinished === 0) await this.settleLateVideos(organizationId, inspectionId);
  }

  /**
   * Ends a submitted inspection's wait for the videos its phone was still
   * sending (2026-11-14): when the last of them is in, or when the wait ran out
   * and what was missing was flagged (`InspectionVideoService.settleOverdueLateVideos`).
   *
   * Once only: the wait is claimed by clearing it, and the call that clears it
   * does the rest. It moves the inspection to review; if the office had already
   * taken it on by hand, gives it what review would have (the summaries, the
   * checklist pre-fill, the comparison); and tells the office in one
   * notification, naming any rooms whose video never arrived. Answers whether
   * it was this call that settled it.
   */
  async settleLateVideos(organizationId: string, inspectionId: string): Promise<boolean> {
    const { count } = await this.prisma.inspection.updateMany({
      where: { id: inspectionId, lateVideosUntil: { not: null } },
      data: { lateVideosUntil: null },
    });
    if (count === 0) return false;
    await this.advanceInspection(inspectionId);
    const [inspection, missing] = await Promise.all([
      this.prisma.inspection.findUnique({
        where: { id: inspectionId },
        select: {
          status: true,
          inspectionType: true,
          propertywareBuilding: { select: { name: true } },
          propertywareUnit: { select: { name: true } },
        },
      }),
      this.prisma.inspectionMedia.findMany({
        where: { inspectionId, failureCode: VIDEO_NEVER_ARRIVED, ...LIVE_RECORDING },
        select: { inspectionArea: { select: { propertyArea: { select: { name: true } } } } },
      }),
    ]);
    if (!inspection) return true;
    if (REVIEW_STATUSES_BY_HAND.includes(inspection.status))
      await this.afterReviewStarts(organizationId, inspectionId, inspection.inspectionType);
    const rooms = [...new Set(missing.map((media) => media.inspectionArea.propertyArea.name))];
    const property = inspection.propertywareBuilding?.name ?? inspection.propertywareUnit?.name ?? null;
    void this.events?.publishOrganizationNotification(
      organizationId,
      rooms.length
        ? {
            kind: 'LATE_VIDEOS_MISSING',
            title: rooms.length === 1 ? 'A video never arrived' : `${rooms.length} videos never arrived`,
            body: [property, `Not sent from the phone: ${rooms.join(', ')}`].filter(Boolean).join(' · '),
            inspectionId,
          }
        : {
            kind: 'LATE_VIDEOS_ARRIVED',
            title: 'Late videos arrived',
            body: [property, 'Every video from the phone is in'].filter(Boolean).join(' · '),
            inspectionId,
          },
    );
    await this.prisma.auditLog
      .create({
        data: {
          organizationId,
          actorUserId: null,
          action: rooms.length ? 'LATE_VIDEOS_MISSING' : 'LATE_VIDEOS_ARRIVED',
          entityType: 'Inspection',
          entityId: inspectionId,
          metadata: { rooms },
        },
      })
      .catch(() => undefined);
    return true;
  }

  private event(inspectionMediaId: string, eventType: string, payloadSummary: object) {
    return this.prisma.mediaProcessingEvent
      .create({ data: { inspectionMediaId, eventType, payloadSummary } })
      .catch(() => undefined);
  }
}
