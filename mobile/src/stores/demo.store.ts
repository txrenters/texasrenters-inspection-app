import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';

import type { CapturePreference } from '../capture/capture-intents';
import type {
  Finding,
  InspectionRoom,
  LocalMedia,
  ProcessingStatus,
  RoomSnapshot,
  UploadItem,
} from '../domain/models';
import { takesAfterSubmit } from '../media/unsent-takes';
import { seedFindings, seedUploads } from '../repositories/mock/data';
import { demoStorage } from '../storage/demo-storage';

interface DemoState {
  hasHydrated: boolean;
  selectedUserId: string | null;
  isOnline: boolean;
  uploadSpeed: 1 | 2 | 3;
  processingFailureEnabled: boolean;
  mockErrorEnabled: boolean;
  roomOverrides: Record<string, Partial<InspectionRoom>>;
  media: LocalMedia[];
  snapshots: RoomSnapshot[];
  uploads: UploadItem[];
  findings: Record<string, Finding>;
  /** Checklist items the technician has marked covered, keyed by area id. */
  areaChecklist: Record<string, string[]>;
  /**
   * Photos or video, chosen for each area of an occupied inspection, keyed by
   * area id. Asked the first time the camera is opened on the area, and read by
   * the camera to decide which capture gets the big button; see
   * `asksCaptureChoice` and `primaryCapture`. Device state, not the office's
   * business.
   *
   * Replaces a single choice per inspection. A handset that recorded one keeps
   * it in storage until the next write drops it: nothing reads it, and an
   * occupied area with no answer of its own is simply asked.
   */
  captureModeByArea: Record<string, CapturePreference>;
  /**
   * The photographs a changed area's next evidence replaces, keyed by area id
   * (the office, 2026-09-30): the area's photographs as they stood when Change
   * Evidence was pressed -- by this phone's key, and by the server's id for
   * ones it only knows from the server. Taken by `replaceOldEvidence` when the
   * first new photograph is taken or picked. Kept across a restart, because a
   * technician can reopen an area and come back to it later.
   */
  evidenceToReplace: Record<string, { photoKeys: string[]; photoIds: string[] }>;
  /**
   * The capture size this phone's back camera was last given (`pickPictureSize`),
   * so the camera opens with it rather than learning it after the first frame.
   * Set on Android, where changing it on a running camera restarts it -- the
   * lag the office saw opening the HVAC camera (2026-09-30). Null until the
   * camera has been opened once, and on a phone that reports no sizes.
   */
  backPictureSize: string | null;
  /**
   * Takes filmed and not yet submitted or discarded, newest first; see
   * `unsent-takes`.
   *
   * One slot once, which the next take overwrote without deleting its file:
   * a take left on the review screen was then never sent and its area read
   * "Not started" (2026-11-30). Each take now keeps its entry until Submit
   * (`saveMedia`), Discard, or the phone sending it on its own.
   */
  draftRecordings: LocalMedia[];
  setHasHydrated: (value: boolean) => void;
  selectUser: (id: string) => void;
  signOut: () => void;
  setOnline: (value: boolean) => void;
  setUploadSpeed: (value: 1 | 2 | 3) => void;
  setProcessingFailure: (value: boolean) => void;
  setMockError: (value: boolean) => void;
  updateRoom: (id: string, update: Partial<InspectionRoom>) => void;
  addDraftRecording: (media: LocalMedia) => void;
  removeDraftRecording: (id: string) => void;
  saveMedia: (media: LocalMedia) => void;
  removeMedia: (id: string) => void;
  addSnapshot: (snapshot: RoomSnapshot) => void;
  updateSnapshot: (id: string, update: Partial<RoomSnapshot>) => void;
  removeSnapshots: (ids: readonly string[]) => void;
  toggleChecklistItem: (areaId: string, itemId: string) => void;
  setCaptureMode: (areaId: string, mode: CapturePreference) => void;
  markEvidenceForReplacement: (areaId: string, old: { photoKeys: string[]; photoIds: string[] }) => void;
  clearEvidenceReplacement: (areaId: string) => void;
  setBackPictureSize: (size: string) => void;
  /** Null clears it, which submitting does. */
  /** Marks items covered without unticking anything — used by transcript matching. */
  markChecklistItemsCovered: (areaId: string, itemIds: readonly string[]) => void;
  enqueueUpload: (item: UploadItem) => void;
  updateUpload: (id: string, update: Partial<UploadItem>) => void;
  removeUpload: (id: string) => void;
  clearLocalEvidence: () => void;
  tickUploads: () => void;
  updateFinding: (id: string, update: Partial<Finding>) => void;
  resetDemoData: () => void;
}

const findingRecord = () =>
  Object.fromEntries(seedFindings.map((finding) => [finding.id, { ...finding }]));

function processingStatus(progress: number): ProcessingStatus {
  if (progress < 0.2) return 'VIDEO_PROCESSING';
  if (progress < 0.4) return 'TRANSCRIBING';
  if (progress < 0.6) return 'ANALYZING';
  if (progress < 0.78) return 'COMPARING_BASELINE';
  if (progress < 1) return 'PREPARING_FINDINGS';
  return 'READY_FOR_REVIEW';
}

const initialDemoData = () => ({
  selectedUserId: null,
  isOnline: true,
  uploadSpeed: 2 as const,
  processingFailureEnabled: false,
  mockErrorEnabled: false,
  roomOverrides: {} as Record<string, Partial<InspectionRoom>>,
  media: [] as LocalMedia[],
  snapshots: [] as RoomSnapshot[],
  uploads: seedUploads.map((item) => ({ ...item })),
  findings: findingRecord(),
  areaChecklist: {} as Record<string, string[]>,
  captureModeByArea: {} as Record<string, CapturePreference>,
  evidenceToReplace: {} as Record<string, { photoKeys: string[]; photoIds: string[] }>,
  backPictureSize: null as string | null,
  draftRecordings: [] as LocalMedia[],
});

export const useDemoStore = create<DemoState>()(
  persist(
    (set, get) => ({
      hasHydrated: false,
      ...initialDemoData(),
      setHasHydrated: (hasHydrated) => set({ hasHydrated }),
      selectUser: (selectedUserId) => set({ selectedUserId }),
      signOut: () => set({ selectedUserId: null }),
      setOnline: (isOnline) => set({ isOnline }),
      setUploadSpeed: (uploadSpeed) => set({ uploadSpeed }),
      setProcessingFailure: (processingFailureEnabled) => set({ processingFailureEnabled }),
      setMockError: (mockErrorEnabled) => set({ mockErrorEnabled }),
      updateRoom: (id, update) =>
        set((state) => ({
          roomOverrides: {
            ...state.roomOverrides,
            [id]: { ...state.roomOverrides[id], ...update },
          },
        })),
      addDraftRecording: (media) =>
        set((state) => ({
          draftRecordings: [media, ...(state.draftRecordings ?? []).filter((item) => item.id !== media.id)],
        })),
      removeDraftRecording: (id) =>
        set((state) => ({ draftRecordings: (state.draftRecordings ?? []).filter((item) => item.id !== id) })),
      saveMedia: (media) =>
        set((state) => ({
          media: [media, ...state.media.filter((item) => item.id !== media.id)],
          roomOverrides: {
            ...state.roomOverrides,
            [media.roomId]: {
              ...state.roomOverrides[media.roomId],
              completionStatus: 'RECORDING_SAVED',
              uploadStatus: 'PENDING',
            },
          },
          draftRecordings: takesAfterSubmit(state.draftRecordings, media),
        })),
      removeMedia: (id) =>
        set((state) => ({ media: state.media.filter((item) => item.id !== id) })),
      setCaptureMode: (areaId, mode) =>
        set((state) => ({
          captureModeByArea: { ...state.captureModeByArea, [areaId]: mode },
        })),
      markEvidenceForReplacement: (areaId, old) =>
        set((state) => ({ evidenceToReplace: { ...(state.evidenceToReplace ?? {}), [areaId]: old } })),
      setBackPictureSize: (backPictureSize) => set({ backPictureSize }),
      clearEvidenceReplacement: (areaId) =>
        set((state) => {
          if (!state.evidenceToReplace?.[areaId]) return state;
          const next = { ...state.evidenceToReplace };
          delete next[areaId];
          return { evidenceToReplace: next };
        }),
      toggleChecklistItem: (areaId, itemId) =>
        set((state) => {
          const current = state.areaChecklist[areaId] ?? [];
          const next = current.includes(itemId)
            ? current.filter((value) => value !== itemId)
            : [...current, itemId];
          return { areaChecklist: { ...state.areaChecklist, [areaId]: next } };
        }),
      markChecklistItemsCovered: (areaId, itemIds) =>
        set((state) => {
          const current = state.areaChecklist[areaId] ?? [];
          // Union, never a replacement: a spoken mention adds coverage but must
          // not silently untick something the technician set by hand.
          const next = [...new Set([...current, ...itemIds])];
          if (next.length === current.length) return state;
          return { areaChecklist: { ...state.areaChecklist, [areaId]: next } };
        }),
      addSnapshot: (snapshot) =>
        set((state) => ({
          snapshots: [
            snapshot,
            ...(state.snapshots ?? []).filter((item) => item.id !== snapshot.id),
          ],
        })),
      updateSnapshot: (id, update) =>
        set((state) => ({
          snapshots: (state.snapshots ?? []).map((item) =>
            item.id === id ? { ...item, ...update } : item,
          ),
        })),
      removeSnapshots: (ids) =>
        set((state) => {
          // A Set because a discarded walkthrough can carry a dozen
          // photographs, and this runs while the technician waits.
          const doomed = new Set(ids);
          return { snapshots: (state.snapshots ?? []).filter((item) => !doomed.has(item.id)) };
        }),
      enqueueUpload: (item) => set((state) => ({ uploads: [item, ...state.uploads] })),
      updateUpload: (id, update) =>
        set((state) => ({
          uploads: state.uploads.map((item) => {
            if (item.id !== id) return item;
            const operationId = item.operationId ?? `upload:${item.mediaId}`;
            const syncState =
              update.status === 'UPLOADING'
                ? 'UPLOADING'
                : update.status === 'FAILED'
                  ? 'FAILED'
                  : update.status === 'COMPLETED'
                    ? 'VERIFYING'
                    : update.status === 'PENDING' || update.status === 'PAUSED'
                      ? 'OFFLINE_PENDING'
                      : (item.__sync?.state ?? 'OFFLINE_PENDING');
            return {
              ...item,
              ...update,
              operationId,
              __sync: {
                operationId,
                state: syncState,
                ...(update.lastError ? { error: update.lastError } : {}),
              },
            };
          }),
        })),
      removeUpload: (id) =>
        set((state) => ({ uploads: state.uploads.filter((item) => item.id !== id) })),
      clearLocalEvidence: () =>
        set({
          media: [],
          snapshots: [],
          uploads: [],
          draftRecordings: [],
        }),
      tickUploads: () => {
        const state = get();
        if (!state.isOnline) return;
        const roomUpdates: Record<string, Partial<InspectionRoom>> = {};
        const uploads = state.uploads.map((item) => {
          if (item.status === 'PENDING') return { ...item, status: 'UPLOADING' as const };
          if (item.status === 'UPLOADING') {
            const progress = Math.min(1, item.progress + 0.035 * state.uploadSpeed);
            if (progress >= 1) {
              roomUpdates[item.roomId] = {
                uploadStatus: 'COMPLETED',
                processingStatus: 'VIDEO_PROCESSING',
              };
              return {
                ...item,
                status: 'COMPLETED' as const,
                progress,
                processingStatus: 'VIDEO_PROCESSING' as const,
                processingProgress: 0.02,
              };
            }
            return { ...item, progress };
          }
          if (item.status === 'COMPLETED' && item.processingStatus !== 'READY_FOR_REVIEW') {
            const nextProgress = Math.min(1, item.processingProgress + 0.025 * state.uploadSpeed);
            const nextStatus =
              state.processingFailureEnabled && nextProgress > 0.52
                ? ('FAILED' as const)
                : processingStatus(nextProgress);
            roomUpdates[item.roomId] = {
              completionStatus: nextStatus === 'READY_FOR_REVIEW' ? 'COMPLETED' : 'RECORDING_SAVED',
              uploadStatus: 'COMPLETED',
              processingStatus: nextStatus,
              reviewStatus: nextStatus === 'READY_FOR_REVIEW' ? 'PENDING_REVIEW' : undefined,
            };
            return {
              ...item,
              processingProgress: nextProgress,
              processingStatus: nextStatus,
            };
          }
          return item;
        });
        set((current) => ({
          uploads,
          roomOverrides: Object.entries(roomUpdates).reduce(
            (all, [id, update]) => ({
              ...all,
              [id]: { ...all[id], ...update },
            }),
            current.roomOverrides,
          ),
        }));
      },
      updateFinding: (id, update) =>
        set((state) => {
          const current = state.findings[id];
          if (!current) return state;
          return { findings: { ...state.findings, [id]: { ...current, ...update } } };
        }),
      resetDemoData: () => set({ ...initialDemoData(), hasHydrated: true }),
    }),
    {
      name: 'texasrenters-demo-state-v2',
      storage: createJSONStorage(() => demoStorage),
      partialize: (state) => ({
        selectedUserId: state.selectedUserId,
        isOnline: state.isOnline,
        uploadSpeed: state.uploadSpeed,
        processingFailureEnabled: state.processingFailureEnabled,
        mockErrorEnabled: state.mockErrorEnabled,
        roomOverrides: state.roomOverrides,
        media: state.media,
        snapshots: state.snapshots,
        uploads: state.uploads,
        findings: state.findings,
        areaChecklist: state.areaChecklist,
        // No store version bump: a missing key takes its initial value on the
        // default shallow merge, and a version without `migrate` would discard
        // every persisted recording and upload instead. The per-inspection
        // choice this replaced is simply no longer written.
        captureModeByArea: state.captureModeByArea,
        // Like the key above: a missing one takes its initial value on merge.
        evidenceToReplace: state.evidenceToReplace,
        backPictureSize: state.backPictureSize,
        // The services checklist used to be kept here, as a draft the review
        // screen held until submission. It is answered on the job screen now
        // and saved to the server as each task is ticked, so the device no
        // longer keeps its own copy. A key nobody writes is simply absent from
        // the next persisted document; nothing has to migrate.
        draftRecordings: state.draftRecordings,
      }),
      /**
       * The default shallow merge, plus the single slot this list replaced: a
       * phone updated with a take still in it keeps that take as a waiting one,
       * so it is sent rather than forgotten.
       */
      merge: (persisted, current) => {
        const { draftRecording: legacy, ...saved } = (persisted ?? {}) as Partial<DemoState> & {
          draftRecording?: LocalMedia | null;
        };
        const drafts = saved.draftRecordings ?? [];
        return {
          ...current,
          ...saved,
          draftRecordings:
            legacy && !drafts.some((item) => item.uri === legacy.uri) ? [legacy, ...drafts] : drafts,
        };
      },
      onRehydrateStorage: () => (state) => state?.setHasHydrated(true),
    },
  ),
);
