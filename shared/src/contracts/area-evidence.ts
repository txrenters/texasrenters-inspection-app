/**
 * Area-first inspection evidence.
 *
 * The review screen is organised by inspection area, not by media type: every
 * recording, photo, condition summary and finding belongs to exactly one area
 * and is read through that area. Two queries back it —
 *
 *  1. a summary of every area, carrying counts and status but **no media**, and
 *  2. an evidence bundle for the one area the reviewer opened.
 *
 * Keeping media out of (1) is the point: the old screen fetched every
 * recording, every photo and every finding for the whole inspection up front.
 */

import type { FindingRejectReason } from './ai-guidance.js';

/**
 * Where an area stands in the capture → analysis → review pipeline.
 *
 * Derived on read from the area's completion status, its media processing
 * states and its findings' review states — never stored. A stored copy would
 * drift the moment a finding was approved or a video finished processing.
 */
import type { PhotoCaptureTimeSource } from './photo-capture-time.js';

export type AreaReviewStatus =
  /** Nothing captured yet. */
  | 'NOT_STARTED'
  /**
   * The technician deliberately skipped this area and gave a reason.
   *
   * Distinct from EVIDENCE_INCOMPLETE, which it used to be folded into. The two
   * look identical on a dashboard and mean opposite things: incomplete is work
   * that stopped halfway, skipped is a decision someone made and can justify —
   * a locked room, a tenant who refused access. Showing "Evidence incomplete"
   * over a reason the technician typed reads as if the app ignored them, and it
   * sends a reviewer chasing evidence that was never going to exist.
   */
  | 'SKIPPED'
  /** Capture began, but the required evidence is not all there. */
  | 'EVIDENCE_INCOMPLETE'
  /** Evidence is present and nothing needs a decision. */
  | 'EVIDENCE_READY'
  /** Media is still transcribing or being analysed. */
  | 'ANALYSIS_PROCESSING'
  /** At least one finding is awaiting a human decision. */
  | 'FINDINGS_NEED_REVIEW'
  /**
   * A reviewer marked the area reviewed and nothing has arrived since, or every
   * finding in it has been decided. Never while a finding still awaits one.
   */
  | 'REVIEWED'
  /** A reviewer asked for re-inspection of something in this area. */
  | 'FOLLOW_UP_REQUIRED'
  /** Media processing failed; the evidence cannot be analysed as it stands. */
  | 'FAILED'
  /**
   * The area's video is still on its way from the technician's phone
   * (2026-11-14): its upload was opened and has not landed. A move-in or
   * move-out may be submitted with videos still sending; review waits for them.
   */
  | 'VIDEO_ARRIVING'
  /**
   * The area's video never reached the server: the inspection's wait for it ran
   * out and it went to review without it (2026-11-14). It is still taken should
   * the phone send it after all.
   */
  | 'VIDEO_NEVER_ARRIVED';

export interface AreaEvidenceCounts {
  recordings: number;
  photos: number;
  findings: number;
  unreviewedFindings: number;
}

/**
 * An administrator's "I have looked at this area".
 *
 * Kept even once it no longer counts, so the console can say who reviewed the
 * area before newer evidence arrived rather than silently dropping the mark.
 */
export interface AreaReviewMark {
  /** When the area was marked reviewed. */
  at: string;
  byName: string | null;
  /**
   * False once evidence has arrived after the mark: it no longer counts, and
   * the area needs looking at again.
   */
  current: boolean;
}

/** Presence flags a reviewer needs before deciding whether to open an area. */
export interface AreaEvidenceFlags {
  primaryRecordingAvailable: boolean;
  overviewPhotoAvailable: boolean;
  conditionSummaryAvailable: boolean;
}

export interface AreaEvidenceSummaryItem {
  /** InspectionArea id — the id every media row points at. */
  id: string;
  /** Catalog PropertyArea id — what findings are keyed by. */
  propertyAreaId: string;
  name: string;
  floorName?: string | null;
  environment: 'INDOOR' | 'OUTDOOR' | 'SEMI_OUTDOOR';
  isRequired: boolean;
  /**
   * The checklist items this visit asks of the area, excluding archived ones:
   * the same list the area's Condition tab shows. The room list for a move-in
   * or move-out, the organization's occupied questions for an occupied or
   * back-to-market visit, one HVAC section for an HVAC area. Zero on a room
   * list means the technician sees a generated fallback rather than nothing, so
   * it is a prompt to configure rather than a fault.
   */
  checklistItemCount: number;
  /**
   * How many of those items are answered, by the Condition tab's rule: a
   * reading, a line of text or a chosen option once given, a status item once
   * any one of Clean, Undamaged or Working is.
   *
   * Counted against the same items as `checklistItemCount`, so the two can be
   * read as "assessed of asked" and agree with the tab. They used to come from
   * different lists, which read "0/7" over a fully answered occupied room.
   */
  checklistAssessedCount: number;
  completionStatus: string;
  reviewStatus: AreaReviewStatus;
  /** The reviewer's mark, null when the area has never been marked reviewed. */
  review?: AreaReviewMark | null;
  /** Why the technician skipped it; null unless the area was skipped. */
  skipReason?: string | null;
  counts: AreaEvidenceCounts;
  evidence: AreaEvidenceFlags;
  /** Most recent capture in this area, or null when nothing was captured. */
  lastEvidenceAt?: string | null;
}

export interface AreaEvidenceSummary {
  inspectionId: string;
  totals: AreaEvidenceCounts & {
    areas: number;
    areasReviewed: number;
    /** Videos still on their way from the technician's phone (2026-11-14). Absent from an older server. */
    videosArriving?: number;
    /** Videos given up on when the wait for them ran out. */
    videosNeverArrived?: number;
  };
  /**
   * Submitted with videos still sending: review waits for them until this
   * moment, then goes ahead without those that never arrived. Null when
   * nothing is awaited.
   */
  lateVideosUntil?: string | null;
  areas: AreaEvidenceSummaryItem[];
  /**
   * Media whose area link is missing. The schema requires an area on every
   * recording and photo, so this is normally empty — it exists so that a future
   * relaxation, or an import, cannot silently hide evidence.
   */
  unassigned: { recordings: number; photos: number };
}

/**
 * A recording's narration word for word, as the server transcribed it.
 *
 * The office reads the whole of it beside the video (2026-10-06): the findings
 * are the AI's reading of the narration, and a reviewer listening through the
 * recording to hear what the technician said about each one was the slow part
 * of the review. Transcribed on the server from Cloudflare's copy of the video,
 * never on the phone.
 */
export interface RecordingTranscript {
  mediaId: string;
  /** Where transcription stands; NONE before it has started. */
  status: 'NONE' | 'PENDING' | 'RUNNING' | 'COMPLETED' | 'FAILED';
  /** One line per utterance, in order, with its seconds in the recording. */
  lines: Array<{ start: number; end: number; text: string }>;
}

/**
 * Saving a recording as an MP4 file, from the console.
 *
 * `ready` carries a link signed for a few minutes that the browser follows at
 * once; Cloudflare answers it as an attachment. `preparing` means Cloudflare is
 * still making the file (ask again shortly); `processing` means the recording
 * itself is not encoded yet. `unavailable` says why there is no file to save.
 */
export type RecordingDownload =
  | { videoId: string; status: 'ready'; url: string; expiresAt: string }
  | { videoId: string; status: 'preparing'; percentComplete: number | null }
  | { videoId: string; status: 'processing' }
  | { videoId: string; status: 'unavailable'; message: string };

export interface AreaRecording {
  id: string;
  recordingType: 'PRIMARY_AREA' | 'ADDITIONAL_ISSUE';
  label?: string | null;
  category?: string | null;
  durationSeconds: number;
  /** As Cloudflare measured the upload; null until it has. */
  widthPx?: number | null;
  heightPx?: number | null;
  uploadStatus: string;
  /**
   * PENDING, PROCESSING, READY or FAILED -- and ANALYSIS_FAILED when only the
   * transcription and AI analysis failed. That recording still plays; FAILED
   * alone means Cloudflare could not encode it.
   */
  processingStatus: string;
  technicianName: string;
  createdAt: string;
  /** Poster frame. Playback itself is requested only when opened. */
  thumbnailUrl?: string | null;
  /**
   * Offsets, in milliseconds, where the technician tapped the shutter during
   * the walkthrough.
   *
   * Android cannot photograph while recording — expo-camera binds either the
   * image or the video use case, never both — so the shutter stores a moment
   * instead of a picture. Surfacing them lets a reviewer jump straight to what
   * the technician wanted looked at, and capture the frame themselves.
   */
  frameMarkersMs: number[];
  /**
   * The latest re-run of this recording's AI analysis, asked for from the
   * console; null when nobody has. RUNNING clears itself after fifteen minutes
   * without an end, which means it died with the server.
   */
  analysisRun?: {
    status: 'RUNNING' | 'COMPLETED' | 'FAILED';
    at: string;
    message?: string | null;
  } | null;
  /** Proxy fallback for storage backends that cannot sign URLs. */
  contentPath: string;
  /**
   * The recording this one was uploaded by the office to replace (2026-12-15).
   * Both are on the room until this one is ready; then the other comes off.
   */
  replacesMediaId?: string | null;
}

export interface AreaPhoto {
  id: string;
  captureType: string;
  label?: string | null;
  notes?: string | null;
  sequenceNumber: number;
  width?: number | null;
  height?: number | null;
  capturedAt: string;
  /** What `capturedAt` rests on; see `PhotoCaptureTimeSource`. */
  captureTimeSource?: PhotoCaptureTimeSource | null;
  /** When the server received the file. */
  receivedAt?: string;
  /** SHA-256 of the file as received, when it was recorded. */
  sha256?: string | null;
  capturedByName: string;
  /** Finding this photo evidences, when it documents a specific one. */
  findingId?: string | null;
  /**
   * A frame the AI filed itself from the video check, rather than one a person
   * took or chose. `capturedByName` is still the technician who filmed it.
   */
  filedByAi?: boolean;
  /** Base path; callers append a width to request a bounded variant. */
  contentPath: string;
}

/** Photos split by role so finding evidence stays attached to its finding. */
export interface AreaPhotoGroup {
  key: 'OVERVIEW' | 'FINDING' | 'SUPPORTING';
  label: string;
  /** Set when the group documents one finding. */
  findingId?: string | null;
  findingTitle?: string | null;
  photos: AreaPhoto[];
}

export interface AreaConditionSummary {
  id: string;
  description: string;
  createdAt: string;
  reviewStatus: string;
}

export interface AreaEvidenceBundle {
  area: {
    id: string;
    propertyAreaId: string;
    name: string;
    floorName?: string | null;
    environment: string;
    isRequired: boolean;
    completionStatus: string;
    reviewStatus: AreaReviewStatus;
    /** The reviewer's mark, null when the area has never been marked reviewed. */
    review?: AreaReviewMark | null;
    skipReason?: string | null;
    technicianNote?: string | null;
  };
  /** Overall narrative for the area; supporting context, not a substitute for findings. */
  conditionSummary?: AreaConditionSummary | null;
  recordings: AreaRecording[];
  photoGroups: AreaPhotoGroup[];
  /** Itemized findings for this area, most severe first. */
  findings: AreaFinding[];
  /**
   * The area's checklist with however it has been assessed, in walk order.
   *
   * Scored during review rather than on site: the reviewer is the one reading
   * the recording and the photographs, and each axis is a judgement about
   * evidence they are already looking at.
   */
  checklist: AreaChecklistEntry[];
  counts: AreaEvidenceCounts;
  /**
   * What the report prints under the area's photographs, when it has been
   * written: the narration tidied into its points, with their moments, and
   * what the room needs. Null until generated; absent from an older backend.
   */
  recordingSummary?: AreaRecordingSummaryView | null;
}

/**
 * One checklist item and its assessment.
 *
 * Each axis is `true`, `false`, or `null` for not assessed. Null is not the same
 * as "no": the report prints those cells blank precisely so a skipped item
 * cannot be read as a fault.
 */
export interface AreaChecklistEntry {
  itemId: string;
  label: string;
  isClean: boolean | null;
  isUndamaged: boolean | null;
  isWorking: boolean | null;
  comment: string | null;
  recordedAt: string | null;
  /**
   * Who wrote the answer: AI when the narration pre-fill filled a row nobody
   * ticked, PERSON otherwise. Null when unanswered, and absent from an older
   * backend. Any tap by a person makes it PERSON.
   */
  source?: 'PERSON' | 'AI' | null;
  /**
   * Seconds into the area's recording when this was answered, so a reviewer can
   * jump to the moment instead of scrubbing. Null when the assessment was made
   * outside a recording — on the web, or after the fact.
   */
  videoTimestampSeconds: number | null;
  /**
   * The printed section heading this item sits under, for grouping a long form
   * on screen. Null on a room checklist, which is a flat list per area.
   */
  section?: string | null;
  /**
   * How the item is answered. Absent means STATUS — every room checklist, and
   * anything recorded before the HVAC form arrived.
   */
  responseType?: 'STATUS' | 'READING' | 'TEXT' | 'CHOICE';
  /** READING only: the unit the measurement was taken in. */
  unit?: string | null;
  /** READING only: what was measured. */
  numericValue?: number | null;
  /** TEXT and CHOICE: the line written, or the option chosen. */
  textValue?: string | null;
}

/**
 * A frame the AI suggests as a finding's photograph. A suggestion until it is
 * accepted, which files it under the finding: by a person, or -- for its
 * sharpest confirmed frame of a finding still awaiting review -- by the AI
 * itself, which a reviewer can still set aside.
 */
export interface AreaFrameSuggestion {
  id: string;
  recordingId: string;
  atMs: number;
  /** 0 is the AI's best. */
  rank: number;
  /** Where in the frame, as fractions from the top-left. The AI's estimate. */
  box: { x: number; y: number; width: number; height: number } | null;
  observation?: string | null;
  status: 'SUGGESTED' | 'ACCEPTED' | 'DISMISSED';
  photoId?: string | null;
  /** Accepted by the AI rather than by a person. */
  filedByAi?: boolean;
}

/**
 * One reviewable finding. Estimate fields are optional and arrive only for
 * viewers permitted to see them; a finding's review state and the state of any
 * proposed amount are deliberately independent.
 */
export interface AreaFinding {
  id: string;
  title: string;
  description: string;
  category: string;
  findingType: string;
  severity: string;
  comparisonResult: string;
  baselineCondition?: string | null;
  confidence: number;
  /** The one thing the AI asks the reviewer to check. */
  recommendedReview?: string | null;
  /**
   * Whose responsibility the AI leans to: TENANT_REVIEW_REQUIRED,
   * OWNER_REVIEW_REQUIRED or UNDETERMINED. A suggestion, never a decision.
   */
  possibleResponsibility?: string | null;
  /**
   * NARRATION; AI_VISION for a problem the AI saw that nobody mentioned;
   * REVIEWER for one a reviewer added because the AI missed it.
   */
  source?: 'NARRATION' | 'AI_VISION' | 'REVIEWER';
  /** What the AI saw when it looked for this in the recording. Null when it has not looked. */
  visual?: {
    status: 'VISIBLE' | 'NOT_VISIBLE' | 'UNCLEAR';
    observation?: string | null;
    checkedAt: string;
    /** The technician's photos of the room the AI saw it in; sharper than the video. */
    photos?: Array<{ id: string; contentPath: string }>;
  } | null;
  /** Whether a move-in photograph of the same item already shows it. */
  baselineVisual?: {
    status: 'PRESENT_AT_MOVE_IN' | 'NOT_AT_MOVE_IN' | 'CANT_TELL';
    note?: string | null;
    /** The move-in photographs compared, to show beside it. */
    photos: Array<{ id: string; contentPath: string }>;
  } | null;
  /** Frames the AI suggests as this finding's photograph, best first. */
  frameSuggestions?: AreaFrameSuggestion[];
  reviewStatus: string;
  createdAt: string;
  /** Recording this finding was observed in, with its moment. */
  recordingId?: string | null;
  videoTimestampStart: number;
  videoTimestampEnd: number;
  photoCount: number;
  lastReview?: {
    status: string;
    reason?: string | null;
    /** Why a rejection was made, when the reviewer chose a reason. */
    reasonCode?: FindingRejectReason | null;
    reviewerName: string;
    createdAt: string;
  } | null;
}

/**
 * A reviewer's request for more evidence in one area.
 *
 * `checklistItemIds` empty means the whole area rather than nothing — that is
 * how a reviewer asks for a re-walk instead of one detail.
 */
export interface AdminEvidenceRequest {
  id: string;
  inspectionId: string;
  inspectionAreaId: string;
  checklistItemIds: string[];
  note: string;
  status: 'OPEN' | 'RESOLVED' | 'CANCELLED';
  requestedAt: string;
  resolvedAt?: string | null;
  inspectionArea: { propertyArea: { name: string } };
}

/** What "Fill from narration" answered for one room. */
export interface AreaChecklistPrefillResult {
  inspectionAreaId: string;
  areaName: string;
  /** Rows nobody had answered, which the AI was asked about. */
  asked: number;
  /** Rows the narration answered. */
  filled: number;
}

/** What "Fill every room" answered: the work runs in the background. */
export interface InspectionChecklistPrefillResult {
  /** False when a run for this inspection is already going. */
  queued: boolean;
  areas: number;
}

/**
 * The office's three groups for what a room needs, in the order the report
 * prints them (the maintenance team's sample, 2026-10-07).
 */
export const RECORDING_ACTION_GROUPS = ['REPAIRS', 'PAINTING', 'CLEANING'] as const;
export type RecordingActionGroup = (typeof RECORDING_ACTION_GROUPS)[number];
export const RECORDING_ACTION_HEADING: Record<RecordingActionGroup, string> = {
  REPAIRS: 'Repairs / Maintenance',
  PAINTING: 'Painting',
  CLEANING: 'Cleaning',
};

/**
 * One thing a room needs, in one line that names what it is about: "Wipe
 * down the door completely", "Shampoo and vacuum the carpet" (the maintenance
 * team, 2026-10-08: a list of places beneath an action only said it twice).
 */
export interface RecordingAction {
  text: string;
  /** Always empty in a summary written since 2026-10-08; an older one may list places. */
  details: string[];
  /**
   * The room checklist item it belongs to, so the report prints it in that
   * item's Comments cell. Null for one that belongs to none of them, which
   * the report prints on an "Other" row.
   */
  itemId?: string | null;
  /** That item's label when the summary was written, for the console. */
  itemLabel?: string | null;
  /**
   * When a person marked it repaired after the walkthrough, and who (the
   * office, 2026-11-21: the make-ready fixed what the move-in walk found, and
   * the report must say so rather than still list it as needed). Absent while
   * it still needs doing. The report prints it as repaired, never as needed.
   */
  repairedAt?: string | null;
  repairedBy?: string | null;
}

/** Marking one of a room's actions repaired after the walkthrough, or taking the mark back. */
export interface RecordingActionRepairInput {
  group: RecordingActionGroup;
  /** The action's text exactly as the summary holds it. */
  text: string;
  repaired: boolean;
}

/**
 * One thing the inspector said is in good order -- clean, undamaged, working
 * or installed: "Walls are good", "Carpet is in good shape", "Window blinds are
 * good and functional".
 *
 * A move-in report prints these beside the item they are about, so it says
 * what is fine as well as what needs doing (the office, 2026-11-19: the
 * report "is all damages" when the house is move-in ready). Each was checked
 * against the inspector's exact words; one that said more than they did was
 * replaced by those words.
 */
export interface RecordingObservation {
  text: string;
  /** The room checklist item it is about; null for none, printed on the "Other" row. */
  itemId?: string | null;
  /** That item's label when the summary was written, for the console. */
  itemLabel?: string | null;
}

/**
 * A room's recordings, summarized for the report.
 *
 * Each recording is its points in order, each at the second it was said in
 * that recording -- the narration with the filler taken out, never anything it
 * did not say. Then what the room needs, grouped as the office groups it, and,
 * on a move-in, what the inspector said is in good order.
 */
export interface RecordingSummary {
  recordings: Array<{
    mediaId: string;
    /** An extra clip's label; null for the room's walkthrough. */
    label: string | null;
    lines: Array<{ start: number; text: string }>;
  }>;
  actions: Array<{ group: RecordingActionGroup; items: RecordingAction[] }>;
  /**
   * What the inspector said is in good order. Written for a move-in only;
   * absent from a summary of any other inspection, and from one written
   * before 2026-11-19, which "Summarize every room" writes again with it.
   */
  observations?: RecordingObservation[];
}

/** The summary as the console shows it. */
export interface AreaRecordingSummaryView extends RecordingSummary {
  generatedAt: string;
  /**
   * False when the report does not print it: a recording was added or
   * transcribed since (`RECORDINGS`), or it was written before actions were
   * tied to checklist items (`FORMAT`). Summarizing again makes it current.
   */
  current: boolean;
  staleReason?: 'RECORDINGS' | 'FORMAT' | null;
}

/** What "Summarize every room" answered: the work runs in the background. */
export interface InspectionRecordingSummaryResult {
  queued: boolean;
  areas: number;
}

/**
 * Every area's summary on one page: the inspection's "Summaries of all areas"
 * tab (the maintenance team, 2026-10-07). Areas in walk order.
 */
export interface InspectionRecordingSummaries {
  areas: Array<{
    inspectionAreaId: string;
    name: string;
    floorName: string | null;
    /** Whether any of its recordings was transcribed with something said. */
    recorded: boolean;
    summary: AreaRecordingSummaryView | null;
  }>;
}
