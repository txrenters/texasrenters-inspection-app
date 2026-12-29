import { useEffect, useMemo, useRef, useState } from 'react';
import { useIsFocused } from '@react-navigation/native';
import { useQueryClient } from '@tanstack/react-query';
import * as Haptics from 'expo-haptics';
import { router } from 'expo-router';
import {
  AlertTriangleIcon,
  CalendarIcon,
  CheckCircle2Icon,
  MapPinIcon,
  MessageSquareIcon,
  MoreHorizontalIcon,
  PauseIcon,
  PhoneIcon,
  PlayCircleIcon,
  UsersIcon,
} from 'lucide-react-native';
import {
  MAX_VISIT_NOTE,
  MOST_VISIT_PHOTOS,
  unansweredRequired,
  visitPhotoCount,
  visitPhotosOfStage,
  type ChecklistAnswer,
} from '@texasrenters/shared';
import { Alert, Linking, Pressable, RefreshControl, ScrollView, Text, TextInput, View } from 'react-native';

import { CompleteVisitSheet } from '@/src/components/CompleteVisitSheet';
import { JobMaterialsCard } from '@/src/components/JobMaterialsCard';
import { NextVisitMap } from '@/src/components/NextVisitMap';
import { NoAccessSheet } from '@/src/components/NoAccessSheet';
import { RefusedWritesCard } from '@/src/components/RefusedWritesCard';
import { VisitChecklistSheet } from '@/src/components/VisitChecklistSheet';
import { VisitEntrySheet } from '@/src/components/VisitEntrySheet';
import { OfficeNotesList } from '@/src/components/OfficeNotes';
import { VisitChecklistCards, VisitWorkLog } from '@/src/components/VisitWorkLog';
import { Button } from '@/src/components/ui';
import type { Inspection } from '@/src/domain/models';
import { queryKeys, useCurrentUser, useInspectionActions } from '@/src/features/queries';
import { useSecondNow } from '@/src/features/useSecondNow';
import { useSessionHeaders } from '@/src/features/useSessionHeaders';
import { useOfficeNotes } from '@/src/features/office-notes';
import { useVisitWork } from '@/src/features/visit-work';
import { registerIcons } from '@/src/lib/icons';
import { lastPlace } from '@/src/location/last-place';
import { onLocationTimerChange } from '@/src/location/location-timer';
import { takeVisitPhoto } from '@/src/media/take-visit-photo';
import { repositories } from '@/src/repositories';
import { ApiConnectionError } from '@/src/storage/offline-record-cache';
import { useThemeColors } from '@/src/lib/theme-colors';
import { INSPECTION_STATUS_TONE_CLASS, inspectionStatusPresentation } from '@/src/utils/inspection-status';
import { formatTimer, formatWorked } from '@/src/utils/job-clock';
import { texasToday } from '@/src/utils/job-day';
import { isJobRemoved } from '@/src/utils/job-removed';
import { withJobNote } from '@/src/utils/job-tasks';
import { visitPlace } from '@/src/utils/next-visit';
import { startAheadWarning } from '@/src/utils/start-ahead';
import { formatVisitDay, formatVisitWindow } from '@/src/utils/visit-window';
import { completeBlocker, itemsUsedNote, newVisitNoteId, newVisitPhotoKey, suggestedStage, type DraftEntry, type DraftPhoto } from '@/src/utils/visit-work';
import {
  directionsUrl,
  mailingAddress,
  onMyWayUrl,
  postalLine,
  visitIsPaused,
  workOrderContacts,
  workOrderDetails,
  workOrderNumber,
  workedMs,
} from '@/src/utils/work-order-visit';

registerIcons(
  AlertTriangleIcon,
  CalendarIcon,
  CheckCircle2Icon,
  MapPinIcon,
  MessageSquareIcon,
  MoreHorizontalIcon,
  PauseIcon,
  PhoneIcon,
  PlayCircleIcon,
  UsersIcon,
);

const KIND: Record<string, string> = { MAINTENANCE: 'Maintenance', PEST_CONTROL: 'Pest control' };
const TABS = ['Visit', 'Details', 'Notes'] as const;
/** While the visit runs (2026-12-28: "when technician press the start visit the ui changed"): the work first. */
const RUNNING_TABS = ['Work', 'Visit', 'Details'] as const;
/** On a part of Jobber's visit this app has nowhere to keep yet; the Schedule's Edit visit says the same. */
const COMING_NEXT = 'Coming next';
type Tab = (typeof TABS)[number] | (typeof RUNNING_TABS)[number];

/** One block of a tab: a heading over what it holds, ruled off from the next as Jobber's are. */
function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <View className="gap-3 border-b-8 border-muted bg-background px-5 py-5">
      <Text className="text-base font-bold text-foreground">{title}</Text>
      {children}
    </View>
  );
}

/**
 * A work order's visit (the office, 2026-12-21), laid out as Jobber's visit
 * is, with our map kept above it: "Visit for" the address, Directions and On
 * my way, the day, Start Visit and Complete Visit side by side with a menu,
 * then Visit, Details and Notes.
 *
 * Instructions and Details are two things, as on the Schedule (2026-12-21):
 * the Instructions are what the office wrote for the visit and are empty
 * until it writes them; the Details are the description the maintenance app
 * sent, with the tenant's contact and the codes on file.
 *
 * It was opening the inspection's job screen, which is built around rooms,
 * videos and the tenant benefit package. That screen and its flow are
 * untouched: this one is only reached for a maintenance or pest control work
 * order.
 *
 * The clock can be paused (2026-12-21: "can we add pause in time?"): the
 * started timer is the Pause button, and a paused one is Resume. The time
 * shown, and the time a completed visit "took", is working time -- the pauses
 * are left out. Each press is kept on the server with its own time, and with
 * where the phone last knew it was when it has that; so is where the visit
 * was started and ended.
 *
 * Once started the screen is the work (2026-12-28): the map and the way there
 * give place to a Work tab, where the technician fills in the checklists the
 * office put on the visit and adds notes and photographs -- before, during and
 * after -- each sent as it is added. Complete Visit asks for after photographs
 * and a closing note, and reminds of required questions left unanswered.
 * One after photograph is required before Complete Visit, and nothing else (the office, 2026-12-29:
 * "after photo is required and items are optional"; until then nothing was).
 *
 * Built a piece at a time ("brick by brick"): Jobber's line items are not here
 * yet, nor a checklist's pictures and signature.
 * Starting and completing are the requests every job makes, so the server's
 * rules, its audit rows and what it tells Jobber are the same.
 */
export function WorkOrderVisit({
  item,
  pull,
  onRemoved,
}: {
  item: Inspection;
  pull: { refreshing: boolean; onRefresh: () => void };
  /** The server said the visit is no longer this technician's. */
  onRemoved: () => void;
}) {
  const id = item.id;
  const actions = useInspectionActions(id);
  // A technician is only ever shown the visits they are on.
  const me = useCurrentUser();
  const theme = useThemeColors();
  const [tab, setTab] = useState<Tab>(item.status === 'IN_PROGRESS' && !item.submittedAt ? 'Work' : 'Visit');
  const [noAccessOpen, setNoAccessOpen] = useState(false);
  const [completing, setCompleting] = useState(false);
  /** Null until written: it starts from the note a visit sent back already holds. */
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [finishing, setFinishing] = useState(false);
  const [clockBusy, setClockBusy] = useState(false);
  const client = useQueryClient();

  const open = item.status === 'SCHEDULED' || item.status === 'IN_PROGRESS';
  const running = item.status === 'IN_PROGRESS' && !item.submittedAt;
  const focused = useIsFocused();
  // The location timer started, resumed or paused this visit: read it again, so the screen says so.
  const reread = pull.onRefresh;
  useEffect(() => onLocationTimerChange((visitId) => (visitId === id ? reread() : undefined)), [id, reread]);
  const paused = running && visitIsPaused(item.pauses);
  // A paused clock stands still, so nothing redraws it.
  const now = useSecondNow(running && focused && !paused);
  const elapsed = workedMs(item, now);
  const status = inspectionStatusPresentation(item.status);

  // Started: the screen turns to the work. Completed, or sent back to be started again: back to the visit.
  const tabs: readonly Tab[] = running ? RUNNING_TABS : TABS;
  useEffect(() => setTab(running ? 'Work' : 'Visit'), [running]);

  const work = useVisitWork(id, true);
  // The office's notes on the job (2026-12-29): read as the screen opens and on a pull.
  const officeNotes = useOfficeNotes(id);
  const headers = useSessionHeaders();
  /** The entry sheet: closed, or opened by Add note or by Add photo. */
  const [adding, setAdding] = useState<'note' | 'photo' | null>(null);
  const [checklistId, setChecklistId] = useState<string | null>(null);
  const [checklistError, setChecklistError] = useState<string | null>(null);
  /** After photographs taken on the Complete sheet, sent as one entry when it is confirmed. */
  const [afterTaken, setAfterTaken] = useState<DraftPhoto[]>([]);
  const [afterOpening, setAfterOpening] = useState(false);
  /** One id for that entry however often Complete is pressed, so a second press adds no second entry. */
  const afterEntryId = useRef(newVisitNoteId());
  /** The items used that were not on the truck, typed on the Complete sheet (2026-12-29): sent as a note of the visit, once. */
  const [itemsTyped, setItemsTyped] = useState('');
  const itemsEntryId = useRef(newVisitNoteId());
  const openChecklist = work.checklists.find((fill) => fill.checklist.id === checklistId) ?? null;
  const photosHeld = visitPhotoCount(work.notes) + work.unsent.reduce((total, entry) => total + entry.draft.photos.length, 0);
  const reminders = useMemo(() => work.checklists.flatMap(unansweredRequired), [work.checklists]);

  const saveEntry = (draft: DraftEntry) => {
    setAdding(null);
    void work.send(draft);
  };
  const saveChecklist = (answers: ChecklistAnswer[]) => {
    if (!checklistId) return;
    setChecklistError(null);
    work.saveChecklist.mutate(
      { checklistId, answers },
      {
        onSuccess: () => setChecklistId(null),
        onError: (failure) =>
          setChecklistError(
            failure instanceof ApiConnectionError
              ? 'Not saved: no connection. Your answers are still here. Try again.'
              : failure instanceof Error && failure.message
                ? failure.message
                : 'The checklist could not be saved. Try again.',
          ),
      },
    );
  };
  const takeAfter = async () => {
    if (afterOpening) return;
    setError(null);
    setAfterOpening(true);
    try {
      const taken = await takeVisitPhoto();
      if (taken) setAfterTaken((current) => [...current, { ...taken, idempotencyKey: newVisitPhotoKey(), stage: 'AFTER' }]);
    } catch (failure) {
      setError(failure instanceof Error && failure.message ? failure.message : 'The camera could not be opened.');
    } finally {
      setAfterOpening(false);
    }
  };

  const number = item.workOrder?.number ?? workOrderNumber(item.propertyNotes);
  const contacts = useMemo(() => workOrderContacts(item.onFile, item.propertyNotes), [item.onFile, item.propertyNotes]);
  const firstPhone = contacts.flatMap((contact) => contact.phones)[0];
  /** The tenant to ring: the first one named with a number. */
  const toCall = contacts.find((contact) => contact.phones.length > 0);
  const access = item.onFile?.access ?? [];
  const details = workOrderDetails(item.workOrder, item.propertyNotes);
  const instructions = item.visitDetails?.trim() ?? '';
  const directions = () => void Linking.openURL(directionsUrl(item.property.address, item.property.cityStateZip));
  const noteDraft = note ?? item.servicesReport?.notes ?? '';

  /** A press on the visit's clock, with the phone's last place when it has one. The pauses come back as they now stand. */
  const clock = async (kind: 'START' | 'PAUSE' | 'RESUME' | 'COMPLETE') => {
    const place = await lastPlace();
    const pauses = await repositories.inspections.visitClock(id, { kind, ...place });
    client.setQueryData<Inspection>(queryKeys.inspection(id), (current) => (current ? { ...current, pauses } : current));
  };
  const togglePause = async () => {
    if (clockBusy) return;
    setClockBusy(true);
    void Haptics.selectionAsync().catch(() => undefined);
    try {
      await clock(paused ? 'RESUME' : 'PAUSE');
    } catch (failure) {
      if (isJobRemoved(failure)) onRemoved();
      else
        Alert.alert(
          paused ? 'The visit did not resume' : 'The visit did not pause',
          // Only a failure to reach the server is the connection's (2026-12-21: told to check the
          // signal on working wifi, when the server had not been given the pause yet).
          failure instanceof ApiConnectionError
            ? 'It needs a connection, so the time is the right one. Check the signal and press again.'
            : 'The server did not take it. Nothing was changed; try again in a few minutes, and tell the office if it keeps happening.',
        );
    } finally {
      setClockBusy(false);
    }
  };

  const startNow = () => {
    if (actions.start.isPending) return;
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => undefined);
    actions.start.mutate(new Date().toISOString(), {
      // Where the visit was started. Never in the way of the start: a phone with no place, or no signal, starts all the same.
      onSuccess: () => void clock('START').catch(() => undefined),
      onError: (failure) => {
        // Held on the phone is started: it is sent when it can.
        if (failure instanceof Error && failure.name === 'QueuedOfflineError') return;
        if (isJobRemoved(failure)) {
          onRemoved();
          return;
        }
        Alert.alert('The visit did not start', 'Check the connection and press Start Visit again.');
      },
    });
  };
  /** A visit booked for a later day asks first, as a job does (2026-12-17). */
  const start = () => {
    const ahead = startAheadWarning(item.scheduledAt, item.property.address, texasToday());
    if (!ahead) {
      startNow();
      return;
    }
    Alert.alert(ahead.title, ahead.message, [
      { text: 'Not this job', style: 'cancel' },
      { text: 'Start anyway', onPress: startNow },
    ]);
  };

  /**
   * Complete Visit is there before Start Visit is pressed, as in Jobber. The
   * server completes only a visit that has started, so one that has not is
   * started first, in the same press.
   */
  const complete = async () => {
    if (finishing) return;
    setError(null);
    setFinishing(true);
    try {
      // One after photograph, sent already or taken on the sheet (2026-12-29). The sheet's button says so too.
      const blocker = completeBlocker({ sent: visitPhotosOfStage(work.notes, 'AFTER').length, taken: afterTaken.length });
      if (blocker) {
        setError(blocker);
        return;
      }
      if (item.status === 'SCHEDULED') await actions.start.mutateAsync(new Date().toISOString());
      // The after photographs first, while the visit still takes them. Not sent is not completed: they stay on
      // the sheet, to send again or to take off.
      if (afterTaken.length) {
        if (!(await work.send({ id: afterEntryId.current, text: '', photos: afterTaken }))) {
          // Held on this sheet, not in the list of unsent entries as well: one place to send them again or take them off.
          work.discard(afterEntryId.current);
          setError('The after photos could not be sent. Check the connection and press Complete visit again.');
          return;
        }
        // With the office now. Any taken after this are a new entry.
        setAfterTaken([]);
        afterEntryId.current = newVisitNoteId();
      }
      // What was used that was not on the truck, as a note of the visit, while the visit still takes one.
      const itemsNote = itemsUsedNote(itemsTyped);
      if (itemsNote) {
        if (!(await work.send({ id: itemsEntryId.current, text: itemsNote, photos: [] }))) {
          work.discard(itemsEntryId.current);
          setError('The items used could not be sent. Check the connection and press Complete visit again, or clear the box to complete without them.');
          return;
        }
        setItemsTyped('');
        itemsEntryId.current = newVisitNoteId();
      }
      // Where it was ended, sent first: the server takes it only while the visit is in progress.
      await clock('COMPLETE').catch(() => undefined);
      await actions.complete.mutateAsync({ servicesReport: withJobNote(item.servicesReport, noteDraft) ?? undefined });
      setCompleting(false);
      setNote(null);
      Alert.alert('Visit completed', 'It is with the office now.', [
        { text: 'Done', onPress: () => router.replace('/(app)/(tabs)/(jobs)/inspections') },
      ]);
    } catch (failure) {
      if (isJobRemoved(failure)) {
        setCompleting(false);
        onRemoved();
        return;
      }
      setError(
        failure instanceof Error && failure.name === 'QueuedOfflineError'
          ? 'No connection. The visit is saved as started; press Complete Visit again once the phone is online.'
          : failure instanceof Error
            ? failure.message
            : 'The visit could not be completed. Try again.',
      );
    } finally {
      setFinishing(false);
    }
  };

  const more = () =>
    Alert.alert('Visit', undefined, [
      { text: 'Could not get in', onPress: () => setNoAccessOpen(true) },
      { text: 'Cancel', style: 'cancel' },
    ]);

  return (
    <View className="flex-1 bg-background">
      <ScrollView
        className="flex-1"
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={{ paddingBottom: 48 }}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
        refreshControl={
          <RefreshControl
            refreshing={pull.refreshing}
            onRefresh={() => {
              pull.onRefresh();
              work.refresh();
              void officeNotes.refetch();
            }}
            tintColor={theme.primary}
          />
        }
      >
        {/* Ours, kept above Jobber's layout: one still pin, and a tap for the way there. */}
        {running ? null : (
          <NextVisitMap className="mx-5 mt-2" label={item.property.address} onOpen={directions} place={visitPlace(item)} />
        )}

        <View className="gap-4 px-5 pb-4 pt-4">
          <View className="gap-1">
            {/* The whole address, not the street alone (the office, 2026-12-21). */}
            <Text className="text-2xl font-bold text-foreground">
              Visit for {mailingAddress(item.property.address, item.property.cityStateZip)}
            </Text>
            <Text className="text-base font-semibold text-primary">
              {item.visitTitle?.trim() || KIND[item.type] || 'Work order'}
              {number ? ` · Work order #${number}` : ''}
            </Text>
          </View>

          <View className="flex-row items-start gap-3">
            <MapPinIcon size={18} className="mt-0.5 text-muted-foreground" />
            <View className="min-w-0 flex-1">
              <Text className="text-sm text-foreground">
                {item.property.address}
                {item.unitName ? ` · ${item.unitName}` : ''}
              </Text>
              <Text className="text-sm text-foreground">{postalLine(item.property.cityStateZip)}</Text>
            </View>
            <View className={`rounded-full px-3 py-1 ${INSPECTION_STATUS_TONE_CLASS[status.tone].bg}`}>
              <Text className={`text-xs font-semibold ${INSPECTION_STATUS_TONE_CLASS[status.tone].text}`}>{status.label}</Text>
            </View>
          </View>

          {/* The tenant, under the address: a press opens the phone's dialer with the number in it (the office, 2026-12-28). */}
          {toCall?.phones[0] ? (
            <Pressable
              accessibilityHint="Opens the dialer"
              accessibilityLabel={`Call ${toCall.name} at ${toCall.phones[0].display}`}
              accessibilityRole="button"
              className="min-h-11 flex-row items-center gap-3 active:opacity-70"
              onPress={() => void Linking.openURL(`tel:${toCall.phones[0]?.dial ?? ''}`)}
            >
              <PhoneIcon size={18} className="text-muted-foreground" />
              <View className="min-w-0 flex-1">
                <Text className="text-sm text-foreground">{toCall.name}</Text>
                <Text className="text-sm font-semibold text-primary">{toCall.phones[0].display}</Text>
              </View>
            </Pressable>
          ) : (
            // Said, not left out: an empty place read as the feature missing ("why i cant see the tenant number?").
            <View className="flex-row items-center gap-3">
              <PhoneIcon size={18} className="text-muted-foreground" />
              <Text className="min-w-0 flex-1 text-sm text-muted-foreground">
                {contacts[0] ? `${contacts[0].name} · no phone number on this work order` : 'No tenant phone number on this work order'}
              </Text>
            </View>
          )}

          {/* There already, once started: the way there gives place to the work. */}
          <View className={running ? 'hidden' : 'flex-row gap-2'}>
            <Button
              accessibilityLabel={`Directions to ${item.property.address}`}
              className="flex-1"
              label="Directions"
              onPress={directions}
              variant="secondary"
            />
            {/* The phone's own text app, to the tenant, with the words written: nothing is sent until they press send. */}
            {firstPhone ? (
              <Button
                accessibilityHint="Opens a text to the tenant saying you are on the way"
                className="flex-1"
                label="On my way"
                onPress={() => void Linking.openURL(onMyWayUrl(firstPhone.dial, item.property.address))}
                variant="secondary"
              />
            ) : null}
          </View>

          <View className="flex-row items-center gap-3">
            <CalendarIcon size={18} className="text-muted-foreground" />
            <Text className="text-sm text-foreground">
              {formatVisitDay(item.scheduledAt)}
              {formatVisitWindow(item) ? ` · ${formatVisitWindow(item)}` : ''}
            </Text>
          </View>

          {item.reopenReason ? (
            <View className="rounded-xl border border-chart-4/30 bg-chart-4/10 p-3">
              <Text className="text-xs font-semibold uppercase tracking-wide text-chart-4">Sent back by the office</Text>
              <Text className="mt-1 text-sm leading-relaxed text-foreground">{item.reopenReason}</Text>
            </View>
          ) : null}

          {open ? (
            <View className="flex-row gap-2">
              {running ? (
                // Started: the button is the time tracker, to the second, and a press pauses or resumes it.
                <Pressable
                  accessibilityHint={paused ? 'Starts the timer again' : 'Stops the timer until you resume'}
                  accessibilityLabel={
                    paused
                      ? `Paused at ${formatWorked((elapsed ?? 0) / 60_000)}. Resume`
                      : `Timer running, ${formatWorked((elapsed ?? 0) / 60_000)} so far. Pause`
                  }
                  accessibilityRole="button"
                  className={`min-h-12 flex-1 flex-row items-center justify-center gap-2 rounded-xl active:opacity-70 ${
                    paused ? 'bg-chart-4/15' : 'bg-chart-2/15'
                  } ${clockBusy ? 'opacity-60' : ''}`}
                  disabled={clockBusy}
                  onPress={() => void togglePause()}
                >
                  {paused ? (
                    <PlayCircleIcon size={18} className="text-chart-4" />
                  ) : (
                    <PauseIcon size={18} className="text-chart-2" />
                  )}
                  <View className="items-start">
                    <Text
                      className={`text-base font-bold ${paused ? 'text-chart-4' : 'text-chart-2'}`}
                      style={{ fontVariant: ['tabular-nums'] }}
                    >
                      {formatTimer(elapsed ?? 0)}
                    </Text>
                    <Text className={`text-[11px] font-semibold ${paused ? 'text-chart-4' : 'text-chart-2'}`}>
                      {paused ? 'Paused · tap to resume' : 'Tap to pause'}
                    </Text>
                  </View>
                </Pressable>
              ) : (
                <Pressable
                  accessibilityLabel="Start Visit"
                  accessibilityRole="button"
                  className="min-h-12 flex-1 flex-row items-center justify-center gap-2 rounded-xl bg-primary active:scale-[0.98]"
                  onPress={start}
                >
                  <PlayCircleIcon size={18} className="text-primary-foreground" />
                  <Text className="text-base font-bold text-primary-foreground">Start Visit</Text>
                </Pressable>
              )}
              <Pressable
                accessibilityHint="Sends the visit to the office as done"
                accessibilityLabel="Complete Visit"
                accessibilityRole="button"
                className="min-h-12 flex-1 items-center justify-center rounded-xl bg-primary active:scale-[0.98]"
                onPress={() => {
                  setError(null);
                  setCompleting(true);
                }}
              >
                <Text className="text-base font-bold text-primary-foreground">Complete Visit</Text>
              </Pressable>
              <Pressable
                accessibilityLabel="More"
                accessibilityRole="button"
                className="min-h-12 w-12 items-center justify-center rounded-xl border border-border active:opacity-70"
                onPress={more}
              >
                <MoreHorizontalIcon size={20} className="text-foreground" />
              </Pressable>
            </View>
          ) : (
            (() => {
              const needsAttention = status.tone === 'attention';
              const StatusIcon = needsAttention ? AlertTriangleIcon : CheckCircle2Icon;
              return (
                <View className="flex-row items-center gap-3 rounded-xl bg-card p-4">
                  <StatusIcon size={22} className={needsAttention ? 'text-destructive' : 'text-chart-3'} />
                  <View className="flex-1">
                    <Text className="text-sm font-semibold text-foreground">
                      {needsAttention ? 'Follow-up needed' : 'Visit completed'}
                      {!needsAttention && elapsed !== null ? ` · took ${formatWorked(elapsed / 60_000)}` : ''}
                    </Text>
                    <Text className="text-xs text-muted-foreground">
                      {needsAttention
                        ? 'The office has asked for another visit. They will reopen this when it is ready for you.'
                        : 'It is with the office. Nothing further is needed from you unless they reopen it.'}
                    </Text>
                  </View>
                </View>
              );
            })()
          )}
        </View>

        <RefusedWritesCard className="mx-5 mb-3" inspectionId={id} />

        <View accessibilityRole="tablist" className="flex-row gap-6 border-b border-border px-5">
          {tabs.map((name) => {
            const chosen = name === tab;
            return (
              <Pressable
                accessibilityRole="tab"
                accessibilityState={{ selected: chosen }}
                className={`min-h-11 justify-center border-b-2 px-1 ${chosen ? 'border-primary' : 'border-transparent'}`}
                key={name}
                onPress={() => setTab(name)}
              >
                <Text className={`text-base font-semibold ${chosen ? 'text-foreground' : 'text-muted-foreground'}`}>{name}</Text>
              </Pressable>
            );
          })}
        </View>

        {tab === 'Visit' ? (
          <>
            {/* The office's own words for this visit. Empty until it writes them (2026-12-21). */}
            <Section title="Instructions">
              <Text className={`text-sm leading-relaxed ${instructions ? 'text-foreground' : 'text-muted-foreground'}`} selectable>
                {instructions || 'The office has written no instructions for this visit.'}
              </Text>
            </Section>
            {/* Every note the office left on the job, under its instructions (2026-12-29). Nothing when there are none. */}
            {officeNotes.notes.length ? (
              <Section title="Office notes">
                <OfficeNotesList notes={officeNotes.notes} />
              </Section>
            ) : null}
            {/*
              Jobber's next two blocks, in their places (the office, 2026-12-21: "where is the
              checklist, product/service and schedule and team?"). A work order has nowhere to keep
              a checklist or line items in this app yet, so they say so rather than take an answer
              that would be lost.
            */}
            <Section title="Checklists">
              <VisitChecklistCards
                checklists={work.checklists}
                onOpen={(fill) => {
                  setChecklistError(null);
                  setChecklistId(fill.checklist.id);
                }}
              />
            </Section>
            <Section title="Product / Service">
              <View className="flex-row items-center justify-between">
                <Text className="text-sm font-semibold text-foreground">Line items</Text>
                <Text className="text-sm text-muted-foreground">{COMING_NEXT}</Text>
              </View>
              <View className="flex-row items-center justify-between">
                <Text className="text-sm font-semibold text-foreground">Subtotal</Text>
                <Text className="text-sm font-semibold text-foreground">$0.00</Text>
              </View>
            </Section>
            <Section title="Schedule">
              <View className="flex-row items-center gap-3">
                <CalendarIcon size={18} className="text-muted-foreground" />
                <Text className="text-sm font-semibold text-foreground">
                  {formatVisitDay(item.scheduledAt)}
                  {formatVisitWindow(item) ? ` · ${formatVisitWindow(item)}` : ''}
                </Text>
              </View>
              <View className="flex-row items-start gap-3 border-t border-border pt-3">
                <UsersIcon size={18} className="mt-0.5 text-muted-foreground" />
                <View className="min-w-0 flex-1">
                  <Text className="text-sm font-semibold text-foreground">Team</Text>
                  <Text className="text-sm text-muted-foreground">{me.data?.name?.trim() || 'You'}</Text>
                </View>
              </View>
            </Section>
            {/* What was taken from the truck for it; nothing where the office keeps no truck for this technician. */}
            <JobMaterialsCard className="mx-5 mt-5" inspectionId={id} onOpen={() => router.push(`/job-stock/${id}`)} />
          </>
        ) : null}

        {tab === 'Work' ? (
          <>
            {work.checklists.length ? (
              <Section title="Checklists">
                <VisitChecklistCards
                  checklists={work.checklists}
                  onOpen={(fill) => {
                    setChecklistError(null);
                    setChecklistId(fill.checklist.id);
                  }}
                />
              </Section>
            ) : null}
            <Section title="Notes and photos">
              <VisitWorkLog
                failed={work.failed}
                headers={headers}
                inspectionId={id}
                notes={work.notes}
                onAddNote={() => setAdding('note')}
                onAddPhoto={() => setAdding('photo')}
                onDiscard={(entry) => work.discard(entry.draft.id)}
                onRetry={(entry) => void work.send(entry.draft)}
                running={running}
                sending={work.sending}
                unsent={work.unsent}
              />
            </Section>
          </>
        ) : null}

        {tab === 'Details' ? (
          <>
            {/* What the maintenance app said the work is. */}
            <Section title="Details">
              <Text className={`text-sm leading-relaxed ${details ? 'text-foreground' : 'text-muted-foreground'}`} selectable>
                {details || 'The work order came with no description.'}
              </Text>
            </Section>
            <Section title="Tenant">
              {contacts.length ? (
                contacts.map((contact, index) => (
                  <View className="gap-2" key={`${contact.name}-${index}`}>
                    <Text className="text-sm font-semibold text-foreground">{contact.name}</Text>
                    {contact.phones.length ? (
                      contact.phones.map((phone) => (
                        <View className="gap-2" key={phone.dial}>
                          <Text className="text-sm text-primary">{phone.display}</Text>
                          <View className="flex-row gap-2">
                            <Button
                              accessibilityLabel={`Call ${contact.name} at ${phone.display}`}
                              className="flex-1"
                              icon={<PhoneIcon size={16} className="text-foreground" />}
                              label="Call"
                              onPress={() => void Linking.openURL(`tel:${phone.dial}`)}
                              variant="secondary"
                            />
                            <Button
                              accessibilityLabel={`Text ${contact.name} at ${phone.display}`}
                              className="flex-1"
                              icon={<MessageSquareIcon size={16} className="text-foreground" />}
                              label="Text"
                              onPress={() => void Linking.openURL(`sms:${phone.dial}`)}
                              variant="secondary"
                            />
                          </View>
                        </View>
                      ))
                    ) : (
                      <Text className="text-sm text-muted-foreground">No phone number on the work order.</Text>
                    )}
                  </View>
                ))
              ) : (
                <Text className="text-sm text-muted-foreground">No tenant is named on this work order.</Text>
              )}
            </Section>
            {access.length ? (
              <Section title="Access">
                {access.map((field) => (
                  <View className="flex-row items-start gap-3" key={field.label}>
                    <Text className="w-28 shrink-0 text-xs uppercase tracking-wide text-muted-foreground">{field.label}</Text>
                    <Text className="flex-1 text-sm leading-relaxed text-foreground" selectable>
                      {field.value}
                    </Text>
                  </View>
                ))}
              </Section>
            ) : null}
          </>
        ) : null}

        {tab === 'Notes' ? (
          <>
            <Section title="Note for the office">
            {open ? (
              <>
                <TextInput
                  accessibilityLabel="Note for the office, optional"
                  className="min-h-32 rounded-xl border border-border bg-background px-4 py-3 text-foreground"
                  maxLength={MAX_VISIT_NOTE}
                  multiline
                  onChangeText={setNote}
                  placeholder="What was done, and anything still needed…"
                  placeholderTextColor={theme.mutedForeground}
                  textAlignVertical="top"
                  value={noteDraft}
                />
                <Text className="text-xs text-muted-foreground">It is sent when you press Complete Visit.</Text>
              </>
            ) : (
              <Text className={`text-sm leading-relaxed ${noteDraft ? 'text-foreground' : 'text-muted-foreground'}`} selectable>
                {noteDraft || 'No note was written for this visit.'}
              </Text>
            )}
            </Section>
            {/* What was added while it ran, to read back. A visit not started yet has none. */}
            {item.status !== 'SCHEDULED' ? (
              <Section title="Notes and photos">
                <VisitWorkLog
                  failed={work.failed}
                  headers={headers}
                  inspectionId={id}
                  notes={work.notes}
                  onAddNote={() => undefined}
                  onAddPhoto={() => undefined}
                  onDiscard={(entry) => work.discard(entry.draft.id)}
                  onRetry={(entry) => void work.send(entry.draft)}
                  running={false}
                  sending={work.sending}
                  unsent={work.unsent}
                />
              </Section>
            ) : null}
          </>
        ) : null}
      </ScrollView>

      <CompleteVisitSheet
        after={{
          sent: visitPhotosOfStage(work.notes, 'AFTER').length,
          taken: afterTaken,
          room: Math.max(0, MOST_VISIT_PHOTOS - photosHeld),
          opening: afterOpening,
          onTake: () => void takeAfter(),
          onRemove: (key) => setAfterTaken((current) => current.filter((photo) => photo.idempotencyKey !== key)),
        }}
        busy={finishing}
        error={error}
        items={{
          inspectionId: id,
          typed: itemsTyped,
          onType: setItemsTyped,
          // The truck's items are picked on the job's Materials screen; Complete Visit is pressed again on the way back.
          onPickFromTruck: () => {
            setCompleting(false);
            router.push(`/job-stock/${id}`);
          },
        }}
        reminders={reminders}
        note={{ draft: noteDraft, onChange: setNote }}
        onClose={() => setCompleting(false)}
        onComplete={() => void complete()}
        took={formatWorked((elapsed ?? 0) / 60_000)}
        visible={completing}
      />

      <VisitEntrySheet
        firstStage={suggestedStage(
          work.notes,
          work.unsent.map((entry) => entry.draft),
        )}
        onClose={() => setAdding(null)}
        onSave={saveEntry}
        room={Math.max(0, MOST_VISIT_PHOTOS - photosHeld)}
        startWithCamera={adding === 'photo'}
        visible={adding !== null}
      />

      <VisitChecklistSheet
        busy={work.saveChecklist.isPending}
        editable={running}
        error={checklistError}
        fill={openChecklist}
        onClose={() => setChecklistId(null)}
        onSave={saveChecklist}
      />

      <NoAccessSheet
        busy={actions.couldNotAccess.isPending}
        onClose={() => setNoAccessOpen(false)}
        onReport={(reason) => actions.couldNotAccess.mutate(reason, { onSettled: () => setNoAccessOpen(false) })}
        visible={noAccessOpen}
      />
    </View>
  );
}
