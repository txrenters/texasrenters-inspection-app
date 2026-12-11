import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { router, Stack, useLocalSearchParams } from 'expo-router';
import {
  CameraIcon,
  CheckCircle2Icon,
  ChevronRightIcon,
  CircleIcon,
  Edit3Icon,
  FileTextIcon,
  ImagePlusIcon,
  ListChecksIcon,
  PlayCircleIcon,
  RotateCwIcon,
  VideoIcon,
} from 'lucide-react-native';
import {
  Image,
  Modal,
  Pressable,
  RefreshControl,
  ScrollView,
  Text,
  TextInput,
  View,
} from 'react-native';

import { Badge, type BadgeTone } from '@/src/components/ui';
import { AreaAnalysisCard } from '@/src/areas/AreaAnalysisCard';
import { OccupiedConditionCard } from '@/src/areas/OccupiedConditionCard';
import { BaselineCard } from '@/src/areas/BaselineCard';
import { WalkthroughGuideCard } from '@/src/areas/WalkthroughGuideCard';
import {
  areaCameraLabel,
  areaStage,
  deriveAreaStatus,
  type AreaStatusDescriptor,
} from '@/src/utils/area-status';
import { BelowHeader } from '@/src/lib/native-header';
import { goBack } from '@/src/lib/navigation';
import {
  asksLockboxQuestions,
  BTM_LOCKBOX_SECTION,
  checklistKindFor,
  hvacSectionOf,
  hvacUnansweredItems,
  InspectionType,
  inspectionRequiresAreaRecording,
  lockboxUnansweredMessage,
  unansweredLockboxQuestions,
} from '@texasrenters/shared';

import {
  AreaChecklistSheet,
  checklistCoverage,
  type ChecklistAnswerPatch,
} from '@/src/capture/AreaChecklistSheet';
import { CaptureChoiceSheet } from '@/src/capture/CaptureChoiceSheet';
import { asksCaptureChoice, type CapturePreference } from '@/src/capture/capture-intents';
import { useAreaChecklist } from '@/src/capture/use-area-checklist';
import { importFromGallery, inspectionAllowsGalleryImport } from '@/src/media/gallery-import';
import { replaceOldEvidence } from '@/src/media/replace-evidence';
import { useDemoStore } from '@/src/stores/demo.store';
import { SEND_UNSUBMITTED_AFTER_MS, waitingTakes } from '@/src/media/unsent-takes';
import { useChecklistFromSummary } from '@/src/capture/useChecklistFromSummary';
import { AreaCompletionChecklist } from '@/src/components/AreaCompletionChecklist';
import { EvidenceRequestCard } from '@/src/components/EvidenceRequestCard';
import { BottomSheet } from '@/src/components/BottomSheet';
import { KeyboardAwareScrollView } from '@/src/components/KeyboardAwareScrollView';
import {
  queryKeys,
  useFindings,
  useRecordChecklistItem,
  useRoom,
  useRoomChecklist,
  useRoomMedia,
  useEvidenceRequests,
  useResolveEvidenceRequest,
  useRoomPhotos,
  useRoomSummaries,
  useUpdateArea,
  useUpdateRoom,
  useUploadActions,
} from '@/src/features/queries';
import { HomeButton } from '@/src/components/HomeButton';
import { DetailSkeleton } from '@/src/components/ui/Skeleton';
import { ApiConnectionError } from '@/src/storage/offline-record-cache';
import { usePullToRefresh } from '@/src/features/usePullToRefresh';
import { areaCompletionGate, deriveAreaRequirements } from '@/src/utils/area-requirements';
import { describeRecordingLocation } from '@/src/utils/upload-status';
import { registerIcons } from '@/src/lib/icons';
import { useThemeColors } from '@/src/lib/theme-colors';
import { Button, PRESS_ROW } from '@/src/components/ui';

registerIcons(
  CameraIcon,
  CheckCircle2Icon,
  ChevronRightIcon,
  CircleIcon,
  Edit3Icon,
  FileTextIcon,
  ImagePlusIcon,
  ListChecksIcon,
  PlayCircleIcon,
  RotateCwIcon,
  VideoIcon,
);

// A stable empty array: returning a fresh [] from the selector would give
// zustand a new reference every render and loop on "getSnapshot should be
// cached".
const EMPTY_CHECKED: string[] = [];

/**
 * The status ramp this screen shares with the inspection list, expressed as the
 * badge tones the design system actually ships. Mapped rather than renamed:
 * `AreaStatusTone` describes what a state means, `BadgeTone` describes how a
 * pill is drawn, and collapsing the two would put UI vocabulary into a module
 * that is deliberately free of it.
 */
const STATUS_BADGE_TONE: Record<AreaStatusDescriptor['tone'], BadgeTone> = {
  neutral: 'neutral',
  info: 'active',
  progress: 'active',
  success: 'done',
  warning: 'pending',
  danger: 'critical',
};

export default function AreaDetailScreen() {
  const { id = '', focus } = useLocalSearchParams<{ id: string; focus?: string }>();
  const client = useQueryClient();
  const room = useRoom(id);
  const inspectionId = room.data?.inspectionId ?? '';
  const media = useRoomMedia(id);
  const photos = useRoomPhotos(id);
  // Scoped to this area: a request about the kitchen is not this room's problem,
  // and showing it here would send the technician to the wrong place.
  const evidenceRequests = useEvidenceRequests(inspectionId);
  const resolveRequest = useResolveEvidenceRequest(inspectionId);
  const areaRequests = (evidenceRequests.data ?? []).filter((request) => request.roomId === id);
  const findings = useFindings(inspectionId);
  /**
   * Poll only while a summary is genuinely on its way.
   *
   * This asked `processingStatus !== 'READY_FOR_REVIEW'`, which is true forever
   * for an area whose analysis failed and for one that was never recorded — so
   * an open area screen issued a request every five seconds, indefinitely. On a
   * mobile connection any one of those can time out, which is where the
   * "did not respond in time" errors came from.
   *
   * `analysisPending` is the server's own answer to the same question and is
   * bounded there: a pipeline that dies mid-run stops reporting pending, so
   * this cannot spin forever the way the status comparison did.
   */
  const summaries = useRoomSummaries(inspectionId, room.data?.analysisPending ?? false);
  const updates = useUpdateRoom(inspectionId, id);
  const pull = usePullToRefresh([room.refetch, media.refetch, photos.refetch, findings.refetch]);
  // The AI summary is transcript-derived, so what it mentions is what the
  // technician talked through. Ticks coverage automatically; never unticks.
  const areaChecklist = useAreaChecklist(id, {
    name: room.data?.name,
    environment: room.data?.environment,
    // The camera passed these and this screen did not, so for an area nobody
    // had configured the two built different fallback lists -- and the summary
    // ticked coverage against items the checklist sheet, then on the camera,
    // never showed. The sheet is on this screen now; one list feeds both.
    category: room.data?.category,
    inspectionType: room.data?.inspectionType,
  });
  useChecklistFromSummary(id, areaChecklist, summaries.byRoomId.get(id));
  /**
   * The authored condition items, for the occupied questions below.
   *
   * `useRoomChecklist` rather than `areaChecklist` above: that one falls back to
   * a *generated* list for areas nobody has configured, and those synthetic ids
   * do not exist on the server, so scoring one would 404. Only authored items
   * can be answered.
   */
  const conditionItems = useRoomChecklist(id);
  const recordCondition = useRecordChecklistItem(id);
  const conditionAssessments = useMemo(
    () => new Map((conditionItems.data ?? []).map((entry) => [entry.id, entry])),
    [conditionItems.data],
  );
  // Persisted per area rather than held on a screen: coverage used to be
  // component state, so stepping out to review a recording and coming back lost
  // every tick the technician had made.
  const checkedItems = useDemoStore((state) => state.areaChecklist[id]) ?? EMPTY_CHECKED;
  const toggleChecklistItem = useDemoStore((state) => state.toggleChecklistItem);
  const [checklistOpen, setChecklistOpen] = useState(false);
  /**
   * Photos or video for this area, and the question that sets it.
   *
   * `open` when it was asked on the way into the camera, which then opens;
   * `change` when the technician asked to change an answer already given,
   * which does not. See `asksCaptureChoice`.
   */
  const chosenCapture = useDemoStore((state) => state.captureModeByArea[id]);
  const setCaptureMode = useDemoStore((state) => state.setCaptureMode);
  const [captureChoice, setCaptureChoice] = useState<'open' | 'change' | null>(null);
  const uploadActions = useUploadActions();
  const updateArea = useUpdateArea(inspectionId, id);
  const theme = useThemeColors();
  /**
   * The photos taken on this device for this area, newest first.
   *
   * The selector returns the store's own array and the filtering happens in a
   * memo. Filtering *inside* the selector allocates a new array on every call,
   * which `useSyncExternalStore` reads as the store having changed — it then
   * re-renders, re-selects, and loops until React gives up.
   *
   * Read from the local store rather than the API: these are `file://` URIs
   * written by `persistRoomSnapshot`, so they render with no network and no
   * bearer token. The server's own photo rows carry an authenticated
   * `contentPath` that a bare <Image> cannot load, and nothing in the app
   * resolves one yet — so this shows what the technician captured, which is
   * what they come back to this screen to check.
   */
  const snapshots = useDemoStore((state) => state.snapshots);
  const updateSnapshot = useDemoStore((state) => state.updateSnapshot);
  const addSnapshot = useDemoStore((state) => state.addSnapshot);
  /** The old photographs a changed area's next evidence replaces: see `replaceOldEvidence`. */
  const replacing = useDemoStore((state) => state.evidenceToReplace?.[id] ?? null);
  const markEvidenceForReplacement = useDemoStore((state) => state.markEvidenceForReplacement);
  const clearEvidenceReplacement = useDemoStore((state) => state.clearEvidenceReplacement);
  const ownerUserId = useDemoStore((state) => state.selectedUserId ?? undefined);
  /**
   * Whether the gallery is open, so a second tap cannot start a second import.
   *
   * The picker is a native screen and slow to appear on a cold library; the
   * button has to say it heard the first tap.
   */
  const [importing, setImporting] = useState(false);
  /** What to tell the technician about the last import, when there is anything. */
  const [importProblem, setImportProblem] = useState<string | null>(null);
  const areaSnapshots = useMemo(
    () => (snapshots ?? []).filter((snapshot) => snapshot.roomId === id),
    [snapshots, id],
  );
  /** Takes filmed here and not submitted, newest first; see `unsent-takes`. Filtered outside the selector, as above. */
  const draftRecordings = useDemoStore((state) => state.draftRecordings);
  const waiting = useMemo(
    () => waitingTakes(draftRecordings, { userId: ownerUserId, roomId: id }),
    [draftRecordings, ownerUserId, id],
  );
  const newestWaiting = waiting[0];
  /**
   * The photo open full screen, by uri.
   *
   * A thumbnail strip with nothing behind the tap is worse than no strip: the
   * technician is checking whether a shot came out, and 80px tells them very
   * little.
   */
  const [viewedPhoto, setViewedPhoto] = useState<string | null>(null);
  const [editOpen, setEditOpen] = useState(false);
  const [editedName, setEditedName] = useState('');
  const [skipOpen, setSkipOpen] = useState(false);
  const [removeOpen, setRemoveOpen] = useState(false);

  /**
   * Where the camera's "Done" lands: the condition questions and "Finish this
   * area", scrolled into view.
   *
   * Arrives as `focus=condition`. The camera returns with `dismissTo`, which
   * hands this screen new params rather than opening a second one, so the
   * scroll runs when the param changes as well as when the section first lays
   * out. Cleared once used, so pulling to refresh does not scroll again.
   */
  const scrollRef = useRef<ScrollView>(null);
  const finishSectionY = useRef<number | null>(null);
  const scrollToFinish = useCallback(() => {
    const y = finishSectionY.current;
    if (focus !== 'condition' || y === null) return;
    scrollRef.current?.scrollTo({ y: Math.max(0, y - 16), animated: true });
    router.setParams({ focus: undefined });
  }, [focus]);
  // A new focus scrolls; the section's own layout calls it for a fresh screen.
  useEffect(() => {
    scrollToFinish();
  }, [scrollToFinish]);

  /**
   * The area could not be read, and nothing of it is stored on the phone.
   *
   * This used to be the skeleton below, which never resolves: the office's error
   * log has a technician opening an area four times in ninety seconds
   * (2026-10-01, "Assigned room was not found.") and meeting a loading screen
   * each time. An area the office removed or merged is gone for good, so the
   * job's lists are asked again on the way back, and the screen says why.
   */
  if (!room.data && room.isError) {
    const offline = room.error instanceof ApiConnectionError;
    const leave = () => {
      void client.invalidateQueries({ queryKey: queryKeys.roomsRoot });
      goBack();
    };
    return (
      <BelowHeader className="bg-background">
        <Stack.Screen options={{ title: 'Area', headerRight: () => <HomeButton /> }} />
        <View className="flex-1 justify-center gap-3 px-6">
          <Text accessibilityRole="header" className="text-lg font-semibold text-foreground">
            This area could not be opened
          </Text>
          <Text className="text-sm leading-5 text-muted-foreground">
            {room.error instanceof Error ? `${room.error.message} ` : ''}
            {offline
              ? 'Try again when you have signal.'
              : 'If the office changed this job’s areas, go back to see the ones it has now.'}
          </Text>
          <Button label="Back to the job" onPress={leave} />
          <Button
            busy={room.isFetching}
            busyLabel="Trying again…"
            label="Try again"
            onPress={() => void room.refetch()}
            variant="secondary"
          />
        </View>
      </BelowHeader>
    );
  }

  if (room.isLoading || !room.data) {
    return (
      <BelowHeader className="bg-background">
        <Stack.Screen options={{ title: '', headerRight: () => <HomeButton /> }} />
        <DetailSkeleton sections={3} />
      </BelowHeader>
    );
  }

  const item = room.data;
  /**
   * An equipment visit, not a condition walkthrough.
   *
   * Drives the guidance copy and the capture steps below. The room script asks
   * for a slow clockwise pass; servicing an air conditioner is the opposite
   * shape of job, filmed standing at one unit.
   */
  const isEquipmentVisit = item.inspectionType === 'HVAC';
  /**
   * A section of the office's HVAC report -- Attic, Filters, A/C unit or
   * Thermostat -- whose rows all have to be answered before it is submitted.
   *
   * Null for the single "HVAC System" area of an inspection created before the
   * sections became areas, which finishes as it always did. Asked only once
   * the section's items have arrived: until then there is nothing to answer,
   * and the server still refuses a section left unanswered.
   */
  const hvacSection = isEquipmentVisit ? hvacSectionOf(item.name) : null;
  /**
   * The sign, supra and lockbox area (Moses, 2026-10-08): both its questions
   * answered before it submits, the notes optional -- the server's rule too.
   */
  const lockboxArea = asksLockboxQuestions(item.inspectionType, item.name);
  /**
   * Its own questions, once they have arrived -- as for an HVAC section, until
   * then there is nothing to answer and the server still decides. Picked out
   * by section: a server from before them sends a hand-named area the
   * condition pair, which stays a condition card answerable as it always was.
   */
  const lockboxQuestions = lockboxArea
    ? (conditionItems.data ?? []).filter((entry) => entry.section === BTM_LOCKBOX_SECTION)
    : [];
  const asksLockbox = lockboxQuestions.length > 0;
  const unansweredItems =
    hvacSection && conditionItems.data
      ? hvacUnansweredItems(conditionItems.data, (entry) => entry).map((entry) => entry.label)
      : asksLockbox
        ? unansweredLockboxQuestions(lockboxQuestions)
        : undefined;
  const roomFindings = (findings.data ?? []).filter((finding) => finding.roomId === item.id);
  const hasRecording = Boolean(media.data?.length);
  // The primary walkthrough is what the pipeline analyses, so it is the one to
  // re-run. Additional clips ride along with it.
  const primaryMediaId = media.data?.[0]?.id ?? null;
  const recordingCount = media.data?.length ?? 0;
  /**
   * Photographs taken here that the server does not have yet.
   *
   * Hoisted above the gate because it is part of the answer, not just the retry
   * control it was written for. This screen counted evidence two different
   * ways: `hasEvidence` below reads these local captures and decides what to
   * *show*, while the gate read only the server's list and decided what is
   * *allowed*. For as long as an upload was pending the two disagreed, and the
   * screen said "In progress — 1 photo saved" directly above "Photograph or
   * recording captured — not met".
   */
  const pendingSnapshots = areaSnapshots.filter(
    (snapshot) => snapshot.uploadStatus !== 'UPLOADED',
  );
  const requirements = deriveAreaRequirements(item, {
    hasPrimaryRecording: hasRecording,
    /**
     * Captured counts, not just delivered.
     *
     * A photograph on the handset is evidence the technician has produced —
     * `completeRoom` flushes the queue before it asks the server, so a pending
     * capture is a completion that will land rather than one that is missing.
     * Reading the server's list alone made an occupied area uncompletable for
     * the fifteen seconds of the review window, and permanently uncompletable
     * with no signal at all.
     */
    photoCount: (photos.data?.length ?? 0) + pendingSnapshots.length,
    findingCount: roomFindings.length,
    // Queued counts as settled: the durable queue will deliver it, and blocking
    // completion on a finished upload would strand a technician with no signal
    // in a property they are trying to leave.
    uploadSettled: hasRecording && item.uploadStatus !== 'FAILED',
    unansweredItems,
    unansweredWording: asksLockbox
      ? { label: 'Both questions answered', hint: lockboxUnansweredMessage }
      : undefined,
  });
  const gate = areaCompletionGate(requirements);
  // The same derivation the inspection list uses, rather than this screen's own
  // reading of `completionStatus`. The hand-rolled tone covered three of six
  // statuses and sent the rest to the amber warning branch, so a skipped or an
  // uploaded area was coloured as a problem.
  const status = deriveAreaStatus(item);
  const stage = areaStage(status.status, hasRecording);
  const alreadyFinished = stage === 'FINISHED';
  // Skipped is finished, but not in the way completed is: the area was never
  // walked, so the screen has different things to say about it.
  const isSkipped = status.status === 'SKIPPED';
  // Photographs can exist without a recording — a technician who shot stills
  // and no video still has evidence, and hiding it because there is no video
  // would be telling them nothing was saved.
  const hasEvidence = hasRecording || areaSnapshots.length > 0;
  /**
   * Whether this visit's questions are the technician's to answer.
   *
   * Read from the shared kind rather than compared to 'OCCUPIED' here, so the
   * screen agrees with whatever the row writer wrote for this inspection.
   */
  const asksOccupiedCondition = checklistKindFor(item.inspectionType) === 'OCCUPIED';
  /**
   * Anything at all recorded against this area, including on the server.
   *
   * Wider than `hasEvidence` above, which asks whether there is something to
   * *show on this screen* and reads local snapshots. This asks whether removal
   * would destroy somebody's work, so it counts the server's own photographs
   * and findings too — and mirrors the refusal `removeArea` applies, so the
   * control is not offered when the request would be refused.
   */
  const hasAnyEvidence =
    hasEvidence || Boolean(photos.data?.length) || roomFindings.length > 0;
  /** Whether this visit has a photos-or-video question to ask at all. */
  const requiresRecording = inspectionRequiresAreaRecording(item.inspectionType);
  /**
   * Whether this visit offers the gallery at all.
   *
   * Occupied and HVAC for now, which are the two the request came from. A
   * move-in or move-out is judged area by area against the other end, so a
   * photograph nobody can place in time is a different kind of evidence there.
   */
  const offersGallery = inspectionAllowsGalleryImport(item.inspectionType);
  /**
   * Opens the camera on this area, asking photos or video first when an
   * occupied area has no answer yet.
   *
   * Asked here, on the way in, rather than over the live camera: the camera
   * then opens bound for the answer, with no rebind while it starts up, and
   * the question is put while the technician can still see the room's
   * briefing. Every way into capture from this screen comes through here.
   * Once a recording exists the camera is for an additional clip, which has
   * already said "video", so that is never asked.
   */
  /**
   * Change Evidence on a submitted area (the office, 2026-09-30): the area goes
   * back to work "as if the first time we are doing the inspection" -- its
   * notes and Submit Evidence come back -- and nothing opens the camera or asks
   * photos or video. Its photographs are only marked: the first new one taken
   * or picked replaces them (`replaceOldEvidence`), so reopening by mistake
   * loses nothing. A refused reopen takes the mark back.
   */
  const changeEvidence = () => {
    markEvidenceForReplacement(id, {
      photoKeys: areaSnapshots.map((snapshot) => snapshot.id),
      photoIds: (photos.data ?? []).map((photo) => photo.id),
    });
    updates.reopen.mutate(undefined, {
      onError: (error) => {
        if (!(error instanceof Error && error.name === 'QueuedOfflineError')) clearEvidenceReplacement(id);
      },
    });
  };
  const openCamera = () => {
    const asks =
      // An HVAC section is photographed, never filmed, so there is no choice to
      // put: the camera opens on photographs.
      !isEquipmentVisit &&
      asksCaptureChoice({
        requiresRecording,
        chosen: chosenCapture,
        additionalClip: hasRecording,
      });
    if (asks) return setCaptureChoice('open');
    router.push(
      hasRecording
        ? `/camera/${inspectionId}/${id}?recordingType=ADDITIONAL_ISSUE`
        : `/camera/${inspectionId}/${id}`,
    );
  };
  /**
   * Attaches photographs the technician already has to this area.
   *
   * Moses Rodriguez, 2026-09-18: "The upload button for the pictures would help
   * so much right now. It does take me a little longer to complete the occupied
   * inspections."
   *
   * The imported photographs join the ordinary upload queue, so this needs no
   * network and no new failure handling -- the strip above fills in as they
   * land, exactly as it does for the camera's. Only a refusal is worth saying
   * anything about: a technician who closed the picker knows they closed it.
   */
  const importFromLibrary = async () => {
    if (importing) return;
    setImporting(true);
    setImportProblem(null);
    try {
      const outcome = await importFromGallery({
        inspectionId,
        roomId: id,
        ownerUserId,
        // After the ones already here, because the sequence is what orders
        // photographs on the office's report.
        existingPhotoCount: areaSnapshots.length + (photos.data?.length ?? 0),
      });
      if (outcome.status === 'DENIED') {
        setImportProblem(
          'TexasRenters Inspect cannot see your photos. Allow photo access in Settings, then try again.',
        );
        return;
      }
      if (outcome.status === 'CANCELLED') return;
      outcome.snapshots.forEach(addSnapshot);
      // A changed area's new photographs replace its old ones.
      if (outcome.snapshots.length) replaceOldEvidence(id);
    } catch {
      // The picker itself failing is rare and not actionable beyond retrying.
      // Said plainly rather than swallowed: a button that does nothing at all
      // is the worst outcome for somebody standing in a property.
      setImportProblem('Those photos could not be added. Try again.');
    } finally {
      setImporting(false);
    }
  };
  const chooseCapture = (mode: CapturePreference) => {
    const opening = captureChoice === 'open';
    setCaptureMode(id, mode);
    setCaptureChoice(null);
    // Only asked on the way in when there is no recording, so this is always
    // the primary capture.
    if (opening) router.push(`/camera/${inspectionId}/${id}`);
  };
  /**
   * Records one answer that is not a yes/no axis: a choice, a reading, a line
   * of text, or a comment.
   *
   * Only what the tap changed. The API takes a complete record, and it gets
   * one -- built from the row as it stands when the answer is sent, every
   * earlier tap included (`checklistAnswerOptions`). Building it here, from the
   * row as drawn, lost the earlier of two quick taps on one row (the office,
   * 2026-09-30). Nothing is being filmed on this screen, so there is no moment
   * in a recording to point the reviewer at.
   */
  const recordAnswer = (itemId: string, patch: ChecklistAnswerPatch) => {
    recordCondition.mutate({ itemId, patch: { ...patch, videoTimestampSeconds: null } });
  };
  /**
   * The area's checklist, behind an entry in the finish section.
   *
   * Every visit with items except an occupied one, whose two questions the card
   * above asks inline. A visit with nothing to score -- a lockbox, a filter
   * delivery -- has no items and shows no entry.
   */
  const offersChecklist = !asksOccupiedCondition && areaChecklist.length > 0;
  const coverage = checklistCoverage(areaChecklist, checkedItems, conditionAssessments);
  /**
   * Whether the list on offer can be answered, or only ticked.
   *
   * Only authored items exist on the server. The generated fallback -- an area
   * nobody configured, or a list not yet fetched -- would offer answers that
   * are refused, so it is offered as a coverage list alone until the real items
   * arrive.
   */
  const checklistAnswerable = Boolean(conditionItems.data?.length);
  // A section's scored rows, and how many are still to answer. Readings are
  // never required, so they are not counted.
  const requiredRows = hvacSection
    ? areaChecklist.filter((entry) => (entry.responseType ?? 'STATUS') === 'STATUS').length
    : 0;
  const answeredRows = Math.max(0, requiredRows - (unansweredItems?.length ?? requiredRows));

  return (
    <View className="flex-1 bg-background">
      {/* The area's name is the bar's title; what kind of room it is, its
          state and its rename sit just under it. */}
      <Stack.Screen options={{ title: item.name, headerRight: () => <HomeButton /> }} />
      {/* Keeps the note being typed above the keyboard; see the component. */}
      <KeyboardAwareScrollView
        ref={scrollRef}
        className="flex-1"
        // Under the transparent bar, scrolled clear of it by the system.
        contentInsetAdjustmentBehavior="automatic"
        // Clears the footer, which grows by the capture line when it shows.
        contentContainerStyle={{ paddingBottom: !requiresRecording && chosenCapture ? 196 : 150 }}
        showsVerticalScrollIndicator={false}
        refreshControl={
          <RefreshControl
            refreshing={pull.refreshing}
            onRefresh={pull.onRefresh}
            tintColor={theme.primary}
          />
        }
      >
        {/* First thing in the area: an outstanding request is the reason the
            technician is standing here again. Its camera opens on the area as
            it is -- an extra clip's camera where there is a recording, which
            takes photographs too -- and never through Change Evidence, which
            a submitted job refuses. */}
        <EvidenceRequestCard
          onCapture={() =>
            router.push(
              hasRecording
                ? `/camera/${inspectionId}/${id}?recordingType=ADDITIONAL_ISSUE`
                : `/camera/${inspectionId}/${id}`,
            )
          }
          onResolve={(requestId) => resolveRequest.mutate(requestId)}
          requests={areaRequests}
          resolving={resolveRequest.isPending}
        />

        <View className="flex-row items-center gap-3 px-5 pb-3 pt-1">
          <View className="min-w-0 flex-1">
            <View className="flex-row items-center gap-2">
              <Text className="min-w-0 shrink text-sm text-muted-foreground">
                {item.floorName} · {item.isRequired ? 'Required' : 'Optional'} room
              </Text>
              {/* Offered only for an area this technician added. One from a
                  floor plan is the office's catalog record, reused by every
                  future inspection of the property, so renaming it from the
                  field would change work nobody here is responsible for — the
                  server refuses it, and a button that always errors is worse
                  than none. */}
              {item.source === 'TECHNICIAN' ? (
                <Pressable
                  accessibilityLabel={`Rename ${item.name}`}
                  accessibilityRole="button"
                  hitSlop={8}
                  onPress={() => {
                    setEditedName(item.name);
                    setEditOpen(true);
                  }}
                >
                  <Edit3Icon size={15} className="text-muted-foreground" />
                </Pressable>
              ) : null}
            </View>
          </View>
          {/* `deriveAreaStatus` already returns a cased label, which is also
              what stops a raw `RECORDING_SAVED` reaching the screen when the
              server sends a status outside the union. */}
          <Badge label={status.label} tone={STATUS_BADGE_TONE[status.tone]} />
        </View>

        {/*
          What a skipped area is, said in words.

          The badge alone reads as one more status pill among several, and the
          reason — the thing a technician wrote and an administrator will read —
          was not on this screen at all. Reported from the field: a skipped area
          looked no different from an unstarted one.
        */}
        {status.status === 'SKIPPED' ? (
          <View className="mx-5 mt-4 rounded-xl border border-border bg-card p-4">
            <Text className="text-base font-bold text-foreground">This area was skipped</Text>
            <Text className="mt-1 text-sm leading-5 text-muted-foreground">
              {item.skipReason
                ? `Reason given: ${item.skipReason}`
                : 'No reason was recorded. It counts as finished, so the inspection can be submitted without it.'}
            </Text>
          </View>
        ) : null}

        {/*
          A take filmed here and left on the review screen. It read as "Not
          started" with nothing to say a video existed, and it was never sent
          (2026-11-30). It goes on its own now; this is the way back to it.
        */}
        {newestWaiting ? (
          <View className="mx-5 mt-4 rounded-xl border border-border bg-card p-4">
            <Text className="text-base font-bold text-foreground">
              {waiting.length === 1
                ? 'A video was filmed here and not submitted'
                : `${waiting.length} videos were filmed here and not submitted`}
            </Text>
            <Text className="mt-1 text-sm leading-5 text-muted-foreground">
              {`Review and submit ${waiting.length === 1 ? 'it' : 'them'} here. If you don't, the phone sends ${
                waiting.length === 1 ? 'it' : 'them'
              } on its own when you leave the app, or ${SEND_UNSUBMITTED_AFTER_MS / 60_000} minutes after filming.`}
            </Text>
            <Pressable
              accessibilityLabel="Review the video not submitted"
              accessibilityRole="button"
              className="mt-3 min-h-12 items-center justify-center rounded-xl bg-primary px-4"
              onPress={() =>
                router.push({
                  pathname: '/(app)/recording-review/[inspectionId]/[areaId]',
                  params: { inspectionId: item.inspectionId, areaId: id, draftId: newestWaiting.id },
                })
              }
            >
              <Text className="font-bold text-primary-foreground">Review video</Text>
            </Pressable>
          </View>
        ) : null}

        {/* Before anything is filmed the screen is a briefing: what this room
            was like, and how to walk it. Both drop away once a recording
            exists — a technician returning to a room they had already walked
            was reading four steps of filming instructions above the evidence
            they came back to check. The baseline reappears below the evidence,
            where it is reference rather than preparation. */}
        {stage === 'NOT_FILMED' ? (
          <>
            {item.baseline ? <BaselineCard baseline={item.baseline} /> : null}
            {/* An HVAC section is never filmed, so "before anything is filmed"
                would keep its briefing up for good: it goes once there is
                anything captured, as a room's goes once it is filmed. */}
            {isEquipmentVisit && hasEvidence ? null : (
              <WalkthroughGuideCard isEquipmentVisit={isEquipmentVisit} />
            )}
          </>
        ) : null}

        {/* Only once something has been captured. An empty evidence card above
            a "Begin Walkthrough" button told the technician nothing they could
            not already see, and its own "No recording saved yet" row competed
            with the footer for the same tap. */}
        {hasEvidence ? (
          <View className="mx-5 mt-4 gap-3 rounded-2xl bg-card p-5">
            <View className="flex-row items-center justify-between">
              <Text className="text-base font-semibold text-foreground">Room Evidence</Text>
              {/* Counts both kinds. It read "N saved" off recordings alone, so a
                technician who had taken ten photos and no video was told
                nothing was saved. */}
              <Text className="text-xs text-muted-foreground">
                {recordingCount} video{recordingCount === 1 ? '' : 's'} · {areaSnapshots.length}{' '}
                photo
                {areaSnapshots.length === 1 ? '' : 's'}
              </Text>
            </View>
            <Text className="text-xs leading-relaxed text-muted-foreground">
              Capture one narrated room walkthrough. Snapshots can be taken before or during the
              recording and upload independently.
            </Text>
            {media.data?.length
              ? media.data.map((recording) => {
                  // A recording that only exists on this device has nothing on the
                  // server to stream, so it stays a plain row rather than offering
                  // playback that would fail.
                  const uploaded = !recording.id.startsWith('local-media-');
                  const label = recording.label || 'Primary room walkthrough';
                  const body = (
                    <>
                      <View className="flex-1">
                        <Text className="text-sm font-semibold text-foreground">{label}</Text>
                        <Text className="mt-0.5 text-xs text-muted-foreground">
                          {recording.durationSeconds}s · {describeRecordingLocation(recording.id)}
                        </Text>
                      </View>
                      {uploaded ? (
                        <PlayCircleIcon size={20} className="text-primary" />
                      ) : (
                        <CheckCircle2Icon size={18} className="text-chart-3" />
                      )}
                    </>
                  );
                  return uploaded ? (
                    <Pressable
                      accessibilityLabel={`Play ${label}`}
                      accessibilityRole="button"
                      className="flex-row items-center justify-between rounded-xl bg-muted p-3 active:scale-[0.98]"
                      key={recording.id}
                      onPress={() =>
                        router.push({
                          pathname: '/(app)/playback/[mediaId]',
                          params: { mediaId: recording.id, title: label },
                        })
                      }
                    >
                      {body}
                    </Pressable>
                  ) : (
                    <View
                      className="flex-row items-center justify-between rounded-xl bg-muted p-3"
                      key={recording.id}
                    >
                      {body}
                    </View>
                  );
                })
              : null}

            {/* Photos, below the recordings in the same card. They were captured
              here and counted toward completion but never shown, so a technician
              had no way to check what they had actually shot without leaving the
              app. Horizontal because a room can hold twenty and a grid would
              push everything below it off the screen. */}
            {areaSnapshots.length ? (
              <ScrollView
                accessibilityLabel={`${areaSnapshots.length} photos in this area`}
                className="-mx-1"
                horizontal
                showsHorizontalScrollIndicator={false}
              >
                {areaSnapshots.map((snapshot) => {
                  const onServer = snapshot.uploadStatus === 'UPLOADED';
                  return (
                    <Pressable
                      accessibilityHint="Opens this photo full screen"
                      // The state belongs in the label, not only in the dot: a
                      // technician using VoiceOver has no other way to learn
                      // that a photograph is still sitting on the handset.
                      accessibilityLabel={`Photo taken ${new Date(snapshot.capturedAt).toLocaleTimeString()}${
                        onServer ? '' : ', not uploaded yet'
                      }`}
                      accessibilityRole="imagebutton"
                      key={snapshot.id}
                      onPress={() => setViewedPhoto(snapshot.uri)}
                    >
                      <Image
                        accessibilityIgnoresInvertColors
                        className="mx-1 h-20 w-20 rounded-xl bg-muted"
                        resizeMode="cover"
                        source={{ uri: snapshot.uri }}
                      />
                      {/* A photograph still on the device looked exactly like
                          one safely on the server, which is how they went
                          unnoticed. */}
                      {onServer ? null : (
                        <View className="absolute right-2 top-1 h-3 w-3 rounded-full border border-background bg-chart-4" />
                      )}
                    </Pressable>
                  );
                })}
              </ScrollView>
            ) : null}

            {/* Automatic retry gives up on a refusal the server will repeat, and
                after enough attempts. Without a way back by hand, those
                photographs would stay on the handset for good. */}
            {pendingSnapshots.length ? (
              <Button
                accessibilityHint="Queues them to send again"
                className="mt-1"
                label={`Retry ${pendingSnapshots.length} photo${pendingSnapshots.length === 1 ? '' : 's'}`}
                onPress={() => {
                  for (const snapshot of pendingSnapshots)
                    updateSnapshot(snapshot.id, {
                      uploadStatus: 'PENDING',
                      attempts: 0,
                      nextAttemptAt: undefined,
                      lastError: undefined,
                    });
                }}
                variant="secondary"
              />
            ) : null}

            {!recordingCount ? (
              <Pressable
                accessibilityHint="Opens the camera for the primary room walkthrough"
                accessibilityLabel="No recording saved yet. Start the primary room walkthrough."
                accessibilityRole="button"
                className="min-h-14 flex-row items-center gap-3 rounded-xl bg-muted p-4 active:scale-[0.98]"
                onPress={openCamera}
              >
                <View className="h-9 w-9 items-center justify-center rounded-full bg-primary/10">
                  <CameraIcon size={18} className="text-primary" />
                </View>
                <View className="min-w-0 flex-1">
                  <Text className="text-sm font-semibold text-foreground">
                    No recording saved yet
                  </Text>
                  <Text className="mt-0.5 text-xs text-muted-foreground">
                    Start the primary room walkthrough
                  </Text>
                </View>
                <ChevronRightIcon size={16} className="text-muted-foreground" />
              </Pressable>
            ) : null}
          </View>
        ) : null}

        {/* Replaces a hard-coded four-item list whose first row ("Baseline
            reviewed") was literally `true` and whose contents had no bearing on
            whether the area could actually be completed.

            Hidden once the area is finished: outstanding requirements on an
            already-completed or skipped area read as an unresolved problem. */}
        {alreadyFinished ? null : (
          <AreaCompletionChecklist requirements={requirements} blockedReason={gate.reason} />
        )}

        {/*
          Where an area is reviewed and handed in.

          This screen already showed the evidence and the outstanding
          requirements, and then offered nothing to do about either: no way to
          say anything about the room, and no way to finish it. An area could be
          photographed and never submitted from here.

          The gap only showed up on a photographs-only visit. A recording routes
          to `recording-review`, which has carried a note field and a submit
          button all along — but that screen is built entirely around a draft
          recording and bails out without one, so an occupied area walked with
          photographs alone reached no review surface at all.

          Shown once there is something to review, and gone once the area is
          finished.
        */}
        {/* Above "Finish this area" rather than inside it: the condition answers
            describe the room, and the card below is about handing it in. Shown
            whether or not the area is finished, because an answer is still
            worth correcting after the fact — unlike the submit control, which
            has nothing left to do. */}
        {/* One measured block, so the camera's "Done" can scroll to the
            questions about the room and the submit control together. */}
        <View
          onLayout={(event) => {
            finishSectionY.current = event.nativeEvent.layout.y;
            scrollToFinish();
          }}
        >
          {asksOccupiedCondition ? (
            <OccupiedConditionCard
              assessments={conditionAssessments}
              items={conditionItems.data ?? []}
              lockbox={asksLockbox}
              onRecord={recordAnswer}
            />
          ) : null}

          {/* The checklist for every other visit, one tap away rather than
              inline: a move-in room runs to a dozen items and an HVAC form to
              sixty. It opened from beside the camera's shutter until the
              product owner, demoing #221, read that as a second copy of this
              screen's questions — so it is here, where "Done" lands, and
              nowhere else. Shown whether or not the area is finished, for the
              same reason as the card above. */}
          {offersChecklist ? (
            <Pressable
              accessibilityHint={
                hvacSection
                  ? "Opens this section's checklist. Every row has to be answered."
                  : "Opens this area's checklist. Optional."
              }
              accessibilityLabel={
                hvacSection
                  ? `${hvacSection} checklist, ${answeredRows} of ${requiredRows} answered`
                  : `Area checklist, ${coverage.covered} of ${coverage.total} covered`
              }
              accessibilityRole="button"
              className="mx-5 mt-4 min-h-14 flex-row items-center gap-3 rounded-xl border border-border bg-card p-4 active:scale-[0.98]"
              onPress={() => setChecklistOpen(true)}
            >
              <View className="h-9 w-9 items-center justify-center rounded-full bg-primary/10">
                <ListChecksIcon size={18} className="text-primary" />
              </View>
              <View className="min-w-0 flex-1">
                <Text className="text-base font-bold text-foreground">
                  {hvacSection ? `${hvacSection} checklist` : 'Area checklist'}
                </Text>
                <Text className="mt-0.5 text-xs text-muted-foreground">
                  {hvacSection
                    ? `${answeredRows} of ${requiredRows} answered · Required`
                    : `${coverage.covered} of ${coverage.total} covered · Optional`}
                </Text>
              </View>
              <ChevronRightIcon size={16} className="text-muted-foreground" />
            </Pressable>
          ) : null}

          {/* Gone once the area is submitted, and back when Change Evidence
              reopens it (the office, 2026-09-30: "then I click change
              evidence, then that's the time it will show the add notes"). */}
          {alreadyFinished || !hasAnyEvidence ? null : (
            <View className="mx-5 mt-4 rounded-xl border border-border bg-card p-4">
              <Text className="text-base font-bold text-foreground">Finish this area</Text>
              {replacing ? (
                <Text accessibilityRole="alert" className="mt-1 text-sm leading-5 text-foreground">
                  Changing the evidence: the next photo you take or pick from the gallery replaces the{' '}
                  {replacing.photoKeys.length + replacing.photoIds.length === 1 ? 'one' : 'ones'} here.
                </Text>
              ) : null}
              <Text
                className="mt-1 text-sm leading-5 text-muted-foreground"
                nativeID="area-note-label"
              >
                Anything the office should know about this {isEquipmentVisit ? 'section' : 'room'}. Optional — findings and photographs
                carry most of it.
              </Text>
              <TextInput
                accessibilityLabel="Notes about this area, optional"
                accessibilityLabelledBy="area-note-label"
                className="mt-3 min-h-20 rounded-xl border border-border bg-background px-4 py-3 text-foreground"
                defaultValue={item.note ?? ''}
                multiline
                /* Saved on blur rather than per keystroke: the same choice the
                   checklist's own text fields make, and the whole note is sent
                   each time so there is nothing to merge. */
                onEndEditing={(event) => updates.note.mutate(event.nativeEvent.text.trim())}
                placeholder="Tenant reported the window sticks…"
                placeholderTextColor={theme.mutedForeground}
                textAlignVertical="top"
              />
              {updates.complete.isError ? (
                <Text accessibilityRole="alert" className="mt-3 text-sm text-destructive">
                  {updates.complete.error instanceof Error
                    ? updates.complete.error.message
                    : 'This area could not be submitted.'}
                </Text>
              ) : null}
              <Button
                accessibilityHint={
                  gate.canComplete
                    ? 'Marks this area finished and returns to the inspection'
                    : gate.reason
                }
                className="mt-4"
                /* Disabled rather than hidden, with the reason above it in the
                   checklist: a control that vanishes tells a technician nothing
                   about what is missing. */
                disabled={!gate.canComplete}
                label="Submit Evidence"
                // Back at once: the evidence and the completion are sent behind
                // the technician, and survive a closed app (`useUpdateRoom`).
                onPress={() => {
                  updates.complete.mutate();
                  goBack();
                }}
              />
            </View>
          )}
        </View>

        {/* The Clean / Undamaged / Working checklist used to sit here, inline.
            The office scores it during review, against the same items: the
            reviewer is the one reading the recording and the photographs. The
            technician's copy moved into the camera, and has now come back to
            this screen as the entry above rather than as a wall of rows —
            both write the same answers, and neither replaces the other.

            The occupied condition card above is a different thing. Those two
            questions are a judgement about the room rather than about the
            evidence, and only the person standing in it can answer them — see
            `OccupiedConditionCard` for why the two are separated. */}

        {/* One card for the analysis and its findings. They are the same
            subject at two moments and were never both on screen, so the second
            heading only ever made a reader work out which one applied. Shown
            only with a recording, because there is nothing else to analyse. */}
        {hasRecording ? (
          <AreaAnalysisCard
            analysisPending={item.analysisPending}
            findings={roomFindings}
            onOpenFinding={(findingId) =>
              router.push({
                pathname: '/(app)/findings/[id]',
                params: { id: findingId, inspectionId },
              })
            }
            onRetry={(mediaId) => uploadActions.retryProcessing.mutate(mediaId)}
            primaryMediaId={primaryMediaId}
            processingStatus={item.processingStatus}
            retryError={uploadActions.retryProcessing.error}
            retrying={uploadActions.retryProcessing.isPending}
          />
        ) : null}

        {/* Reference rather than preparation once the room is filmed: this is
            what a technician checks a finding against, so it belongs under the
            evidence rather than above the instructions. */}
        {stage !== 'NOT_FILMED' && item.baseline ? <BaselineCard baseline={item.baseline} /> : null}

        {/* There is no "Mark Complete" here any more.

            Completion is the upload succeeding. The technician already decided
            when they submitted the walkthrough, and a second button afterwards
            could only be forgotten — leaving an area that blocks submission of
            an inspection whose evidence is safely stored. The status line above
            says where the upload has got to instead.

            Adding more video stays available at every stage, including after
            the area completes: noticing something else in a room is normal, and
            an extra clip does not undo the walkthrough. The footer is the one
            place that offers it — a second button here pushed the identical
            route and was pure duplication. */}
        {/* Only while there is nothing to skip.
            Skipping means "this area was not inspected", which is a claim the
            evidence contradicts once a walkthrough has been recorded — and
            offering it there invites a technician to file a recorded area as
            uninspected. Finished areas lose it for the same reason. */}
        {hasRecording || alreadyFinished ? null : (
          /*
            `secondary`, not `quiet`.
        
            `quiet` carries no fill and no border, so it renders as a line of
            text — and was read in the field as a label rather than something
            you could press. The intent behind it was right: skipping is a claim
            about the property, not a shortcut, and it should not compete with
            the primary action. A bordered secondary button says both things,
            where invisibility only said one.
          */
          <Button
            accessibilityHint="Asks you to confirm, then records this area as not inspected"
            accessibilityLabel="Mark area as skipped"
            className="mx-5 mt-4"
            label="Mark as Skipped"
            onPress={() => setSkipOpen(true)}
            variant="secondary"
          />
        )}

        {/*
          Removal, for a room the property does not have.

          Distinct from skipping, and the distinction is the point. Skipping
          says "this room exists and was not inspected"; removing says "this is
          not a room here" — which a standard-template layout gets wrong on
          every property that is not a three-bed, and which the technician
          standing in the hall can see and an administrator cannot.

          Offered on the same terms as skipping: only while the area holds
          nothing. The server refuses a removal with evidence anyway, but a
          control that is going to be refused should not be offered — and
          hiding it keeps the two actions from looking interchangeable.

          Never for a back-to-market visit's sign, supra and lockbox: every one
          of those visits ends there (Moses, 2026-10-08), and the server
          refuses it. It can still be skipped, with a reason.
        */}
        {hasAnyEvidence ||
        alreadyFinished ||
        (lockboxArea && item.inspectionType === InspectionType.BACK_TO_MARKET) ? null : (
          <Button
            accessibilityHint="Asks to confirm, then takes this area off the inspection"
            accessibilityLabel="Remove this area from the inspection"
            className="mx-5 mt-2"
            label="Remove Area"
            onPress={() => setRemoveOpen(true)}
            variant="secondary"
          />
        )}
      </KeyboardAwareScrollView>

      <View className="absolute bottom-0 left-0 right-0 border-t border-border bg-background px-5 pb-8 pt-3">
        {/*
          What the camera leads with here, and the way to change it.

          Only once an occupied area has an answer: before that, opening the
          camera asks. Beside the button it affects rather than in the body,
          so the answer is in view at the moment it matters and a wrong one
          costs a tap rather than a hunt.
        */}
        {!requiresRecording && chosenCapture ? (
          <Pressable
            accessibilityHint="Choose whether the camera's big button takes photos or video in this area"
            accessibilityLabel={`${chosenCapture === 'PHOTO' ? 'Photos' : 'Video'} first in this area. Change`}
            accessibilityRole="button"
            className={`mb-1 min-h-11 flex-row items-center justify-center gap-1.5 ${PRESS_ROW}`}
            onPress={() => setCaptureChoice('change')}
          >
            {chosenCapture === 'PHOTO' ? (
              <CameraIcon size={14} className="text-muted-foreground" />
            ) : (
              <VideoIcon size={14} className="text-muted-foreground" />
            )}
            <Text className="text-sm text-muted-foreground">
              {chosenCapture === 'PHOTO' ? 'Photos first' : 'Video first'} ·{' '}
              <Text className="font-semibold text-primary">Change</Text>
            </Text>
          </Pressable>
        ) : null}
        {/* This carried no accessible label of its own, so a screen reader read
            the button's own text — which is right, but only by accident, and it
            said nothing about where the button goes. */}
        {/*
          A skipped area was offering "Begin Walkthrough" as though nothing had
          happened to it — the loudest control on the screen inviting the
          technician to start work they had just recorded as not being done.
          Reported from the field.

          It still opens the camera, because skipping by mistake has to be
          recoverable and completing an area clears its skip reason on the
          server. What changes is that the screen stops pretending: the label
          says what it would be doing, and it steps back from primary so it no
          longer reads as the expected next action.

          A *completed* area keeps a loud button on purpose, "Change Evidence":
          noticing something else in a finished room is normal, and adding to
          or retaking its evidence does not undo the submission.
        */}
        {/*
          Photographs the technician already has.

          Under the camera button rather than beside it: this is the second
          answer, and a full-width secondary keeps the primary action the
          loudest thing on the screen. Offered on every area, including a
          skipped one -- a photograph is how somebody shows why it was skipped.
        */}
        {offersGallery && importProblem ? (
          <Text className="mb-2 text-center text-sm text-destructive">{importProblem}</Text>
        ) : null}
        {offersGallery ? (
          <Button
            accessibilityHint="Opens your photo library to attach photographs to this area"
            busy={importing}
            busyLabel="Opening Photos…"
            className="mb-2"
            icon={<ImagePlusIcon size={18} className="text-foreground" />}
            label="Add From Gallery"
            onPress={importFromLibrary}
            variant="secondary"
          />
        ) : null}
        <Button
          accessibilityHint={
            isSkipped
              ? 'Opens the camera and inspects this area after all'
              : alreadyFinished
                ? 'Reopens this area so its evidence can be taken again'
                : 'Opens the camera'
          }
          icon={
            isSkipped ? null : hasRecording || alreadyFinished ? (
              <CameraIcon size={18} className="text-primary-foreground" />
            ) : (
              <PlayCircleIcon size={18} className="text-primary-foreground" />
            )
          }
          /**
           * "Begin" only when nothing has been captured.
           *
           * Taking a photograph starts the area — that is the whole of what
           * starting means here — but the label went on saying Begin, so a
           * technician who had photographed a room came back to a screen
           * offering to start it. Reported from the field alongside the same
           * confusion on the area's status.
           *
           * Three labels for three states, and `hasAnyEvidence` is the one that
           * knows about photographs: a recording earns "Record Additional
           * Video" because that is what a second take is, photographs alone
           * earn "Continue", and an untouched area earns "Begin".
           *
           * And a submitted area earns "Change Evidence" (the office,
           * 2026-09-30): "Continue Walkthrough" on an area already handed in
           * read as if the submission had not happened, and hid that its
           * evidence could still be changed.
           */
          label={areaCameraLabel({
            replacing: Boolean(replacing),
            skipped: isSkipped,
            finished: alreadyFinished,
            hasRecording,
            hasEvidence: hasAnyEvidence,
          })}
          onPress={alreadyFinished && !isSkipped ? changeEvidence : openCamera}
          variant={isSkipped ? 'secondary' : 'primary'}
        />
      </View>

      {/* 'alert' so a screen reader reports the context switch instead of
          silently moving focus into a new layer. */}
      {/* Fills the screen rather than sitting in a card: the point is to see
          the photograph, and `contain` keeps the whole frame visible whatever
          shape it was shot in. Tapping anywhere closes it — there is nothing
          else to do here, so a dedicated close button would be one more thing
          to aim at one-handed. */}
      <Modal
        animationType="fade"
        onRequestClose={() => setViewedPhoto(null)}
        transparent
        visible={viewedPhoto !== null}
      >
        <Pressable
          accessibilityHint="Closes the photo"
          accessibilityLabel="Close photo"
          accessibilityRole="button"
          className="flex-1 items-center justify-center bg-black/95"
          onPress={() => setViewedPhoto(null)}
        >
          {viewedPhoto ? (
            <Image
              accessibilityIgnoresInvertColors
              className="h-full w-full"
              resizeMode="contain"
              source={{ uri: viewedPhoto }}
            />
          ) : null}
        </Pressable>
      </Modal>

      <BottomSheet
        accessibilityRole="alert"
        animationType="fade"
        onClose={() => setEditOpen(false)}
        visible={editOpen}
      >
        <Text className="text-xl font-bold text-foreground">Rename this area</Text>
        <Text nativeID="area-name-label" className="mt-2 text-sm leading-5 text-muted-foreground">
          Correct the name you gave this area. The office sees the change straight away.
        </Text>
        <TextInput
          accessibilityLabel="Area name"
          accessibilityLabelledBy="area-name-label"
          autoFocus
          className="mt-4 min-h-12 rounded-xl border border-border bg-card px-4 py-3 text-foreground"
          onChangeText={setEditedName}
          placeholder="Area name"
          placeholderTextColor={theme.mutedForeground}
          value={editedName}
        />
        {updateArea.error ? (
          <Text className="mt-2 text-xs leading-5 text-destructive">
            {updateArea.error.message}
          </Text>
        ) : null}
        <View className="mt-4 flex-row gap-3">
          <Button
            className="flex-1"
            label="Cancel"
            onPress={() => setEditOpen(false)}
            variant="secondary"
          />
          {/* Was `bg-primary/40` when unavailable, which faded the label along
              with the fill. The disabled state is a `muted` surface now, so the
              word "Save" stays readable while clearly reading as inert. */}
          <Button
            accessibilityLabel="Save the area name"
            busy={updateArea.isPending}
            busyLabel="Saving…"
            className="flex-1"
            disabled={!editedName.trim() || editedName.trim() === item.name}
            label="Save"
            onPress={() =>
              updateArea.mutate(
                { name: editedName.trim() },
                { onSuccess: () => setEditOpen(false) },
              )
            }
          />
        </View>
      </BottomSheet>

      <BottomSheet
        accessibilityRole="alert"
        animationType="fade"
        onClose={() => setSkipOpen(false)}
        visible={skipOpen}
      >
        {/*
          A confirmation, not a form.

          This asked for a written reason and refused to proceed without one.
          Field feedback, 2026-09-09: an occupied inspection is walked in about
          fifteen minutes, and the commonest skip — a bedroom the tenant has
          locked, a room in use — is fully described by the fact that it was
          skipped. A required free-text box mid-walkthrough is answered with
          whatever clears it, and "n/a" forty times a week tells an
          administrator less than an empty column, because an empty column does
          not look like an answer.

          The skip is still recorded, and is still a decision with the
          technician's name on it: `completionStatus: SKIPPED` with a
          `completedAt`, which is what the report and the review screen read.
          What is gone is the toll, not the record.
        */}
        <Text className="text-xl font-bold text-foreground">Skip this room?</Text>
        <Text className="mt-2 text-sm leading-5 text-muted-foreground">
          It will be recorded as skipped and counted as finished, so you can submit the inspection
          without it. No photograph or recording is kept for this room.
        </Text>
        <Text className="mt-2 text-sm leading-5 text-muted-foreground">
          You can come back and inspect it while this inspection is still open.
        </Text>
        <View className="mt-5 flex-row gap-3">
          <Button
            className="flex-1"
            label="Cancel"
            onPress={() => setSkipOpen(false)}
            variant="secondary"
          />
          <Button
            busy={updates.skip.isPending}
            busyLabel="Saving…"
            className="flex-1"
            label="Skip Room"
            onPress={() =>
              updates.skip.mutate(undefined, {
                onSuccess: () => {
                  setSkipOpen(false);
                  goBack();
                },
              })
            }
          />
        </View>
      </BottomSheet>

      {/*
        Removal, confirmed rather than justified.

        Deliberately worded to separate it from skipping, which sits two lines
        above it in the same screen: skipping records a room that exists and was
        not inspected, removal says the room is not there. Confusing the two
        would either lose a real room from a report or file an invented one as
        deliberately uninspected.
      */}
      <BottomSheet
        accessibilityRole="alert"
        animationType="fade"
        onClose={() => setRemoveOpen(false)}
        visible={removeOpen}
      >
        <Text className="text-xl font-bold text-foreground">Remove {item.name}?</Text>
        <Text className="mt-2 text-sm leading-5 text-muted-foreground">
          Use this when the property does not have this room. It comes off this inspection and
          stops counting toward finishing it.
        </Text>
        <Text className="mt-2 text-sm leading-5 text-muted-foreground">
          If the room exists but you cannot inspect it, skip it instead — that keeps it on the
          report with your reason.
        </Text>
        {updates.remove.isError ? (
          <Text accessibilityRole="alert" className="mt-3 text-sm text-destructive">
            {updates.remove.error instanceof Error
              ? updates.remove.error.message
              : 'The area could not be removed.'}
          </Text>
        ) : null}
        <View className="mt-5 flex-row gap-3">
          <Button
            className="flex-1"
            label="Cancel"
            onPress={() => setRemoveOpen(false)}
            variant="secondary"
          />
          <Button
            busy={updates.remove.isPending}
            busyLabel="Removing…"
            className="flex-1"
            label="Remove Area"
            // The sheet is where the weight belongs: this is the tap that
            // deletes, and it should not look like the one that cancels.
            variant="destructive"
            onPress={() =>
              updates.remove.mutate(undefined, {
                // Back to the inspection: the screen behind this sheet is about
                // a room that no longer exists.
                onSuccess: () => {
                  setRemoveOpen(false);
                  goBack();
                },
              })
            }
          />
        </View>
      </BottomSheet>

      <CaptureChoiceSheet
        areaName={item.name}
        current={captureChoice === 'change' ? chosenCapture : undefined}
        onChoose={chooseCapture}
        onClose={() => setCaptureChoice(null)}
        opensCamera={captureChoice === 'open'}
        visible={captureChoice !== null}
      />

      {offersChecklist ? (
        <AreaChecklistSheet
          areaName={item.name}
          required={Boolean(hvacSection)}
          // Keyed by item id so a row can read its own answers without scanning
          // the list once per render.
          assessments={conditionAssessments}
          checkedIds={checkedItems}
          items={areaChecklist}
          onAssess={
            checklistAnswerable
              ? (itemId, axis, next) =>
                  // The axis alone: the whole record is built from the row as it
                  // stands when this is sent, so a Y then an N tapped quickly on
                  // one row both survive (`checklistAnswerOptions`).
                  recordCondition.mutate({ itemId, patch: { [axis]: next, videoTimestampSeconds: null } })
              : undefined
          }
          onClose={() => setChecklistOpen(false)}
          onRecord={checklistAnswerable ? recordAnswer : undefined}
          onToggle={(itemId) => toggleChecklistItem(id, itemId)}
          visible={checklistOpen}
        />
      ) : null}
    </View>
  );
}
