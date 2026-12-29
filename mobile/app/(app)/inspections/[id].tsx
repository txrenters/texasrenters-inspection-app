import { useState } from 'react';
import { useIsFocused } from '@react-navigation/native';
import * as Haptics from 'expo-haptics';
import { router, Stack, useLocalSearchParams } from 'expo-router';
import {
  AlertTriangleIcon,
  CalendarXIcon,
  CheckCircle2Icon,
  ClockIcon,
  FlagIcon,
  MapPinIcon,
  PlayCircleIcon,
} from 'lucide-react-native';
import { Alert, Pressable, RefreshControl, ScrollView, Text, View } from 'react-native';
import {
  inspectionIsWorkOrder,
  parseVisitDetails,
  reportableServices,
  type ReportableVisitService,
  type VisitServicesReport,
} from '@texasrenters/shared';

import { EndJobSheet } from '@/src/components/EndJobSheet';
import { HomeButton } from '@/src/components/HomeButton';
import { JobFileCard } from '@/src/components/JobFileCard';
import { JobMaterialsCard } from '@/src/components/JobMaterialsCard';
import { JobTasksCard } from '@/src/components/JobTasksCard';
import { NoAccessSheet } from '@/src/components/NoAccessSheet';
import { NotDoneSheet } from '@/src/components/NotDoneSheet';
import { RefusedWritesCard } from '@/src/components/RefusedWritesCard';
import { OfficeNotesCard } from '@/src/components/OfficeNotes';
import { VisitDetailsCard } from '@/src/components/VisitDetailsCard';
import { WorkOrderVisit } from '@/src/components/WorkOrderVisit';
import { Button } from '@/src/components/ui';
import { DetailSkeleton } from '@/src/components/ui/Skeleton';
import { useOfficeNotes } from '@/src/features/office-notes';
import { useFiltersArea, useInspection, useInspectionActions, useRooms } from '@/src/features/queries';
import { usePullToRefresh } from '@/src/features/usePullToRefresh';
import { useSecondNow } from '@/src/features/useSecondNow';
import { registerIcons } from '@/src/lib/icons';
import { BelowHeader } from '@/src/lib/native-header';
import { useThemeColors } from '@/src/lib/theme-colors';
import { deriveAreaStatus } from '@/src/utils/area-status';
import {
  asksClosingComments,
  closingCommentsToSend,
  EMPTY_CLOSING_COMMENTS,
  type ClosingComments,
} from '@/src/utils/closing-comments';
import { jobEndedMessage, planEndJob } from '@/src/utils/end-job';
import { sendUnsentTakes } from '@/src/media/unsent-takes.phone';
import { formatTimer, formatWorked, jobElapsed } from '@/src/utils/job-clock';
import { texasToday } from '@/src/utils/job-day';
import { isJobRemoved } from '@/src/utils/job-removed';
import {
  filterRulesFor,
  jobChecklistProblems,
  jobTasks,
  toggledService,
  withServiceAnswer,
  withJobNote,
  withUntickedNotDone,
  type JobTask,
} from '@/src/utils/job-tasks';
import { INSPECTION_STATUS_TONE_CLASS, inspectionStatusPresentation } from '@/src/utils/inspection-status';
import { startAheadWarning } from '@/src/utils/start-ahead';
import { evaluateSubmissionGate } from '@/src/utils/submission-gate';
import { formatVisitDay, formatVisitWindow } from '@/src/utils/visit-window';

registerIcons(AlertTriangleIcon, CalendarXIcon, CheckCircle2Icon, ClockIcon, FlagIcon, MapPinIcon, PlayCircleIcon);

/**
 * One job, in the steps the office asked for (2026-09-18):
 *
 * "once they click that property they should be able to see this screen start
 * job then if they confirm time tracker starts then the list of the jobs screen
 * appear -- Pest control just a check box, filter change can be clicked, then
 * inspection can be clicked also -- on the bottom of it there's an end job
 * button that submits the job."
 *
 * So a scheduled job shows the property, what is booked and the office's notes,
 * with Start job under them. The timer starts on the tap -- the office asked for
 * the confirmation to go (2026-09-29), so nothing stands between. A started job
 * is its list and a running timer, with End job under it. End job is the
 * submission: it sends the technician back to anything unfinished, sends a
 * service left unticked as not done and to be booked again (2026-09-29), and
 * submits once they confirm.
 */

/** What each kind of visit is called on the handset. */
const INSPECTION_TYPE_LABEL: Record<string, string> = {
  MOVE_IN: 'Move-in inspection',
  MOVE_OUT: 'Move-out inspection',
  OCCUPIED: 'Occupied inspection',
  BACK_TO_MARKET: 'Back-to-market inspection',
  // The office's own name for it, as its report is titled.
  HVAC: 'HVAC inspection',
  ROOF: 'Roof inspection',
  SUPRA_LOCKBOX_PLACEMENT: 'Lockbox placement',
  SUPRA_LOCKBOX_REMOVAL: 'Lockbox removal',
  AC_FILTER_DELIVERY: 'AC filter delivery',
  MAINTENANCE: 'Maintenance work order',
  PEST_CONTROL: 'Pest control work order',
};

const isService = (task: JobTask): task is JobTask & { key: ReportableVisitService } => task.key !== 'inspection';

/** The platform's bar: "Job", the back chevron, and the way home. */
const jobHeader = <Stack.Screen options={{ title: 'Job', headerRight: () => <HomeButton /> }} />;

/**
 * A job no longer on this technician's schedule, opened from a list or a notification.
 *
 * With what this phone saved for it and the server refused: a job Jobber
 * closed mid-visit is exactly where the start and the submissions are turned
 * away, and this is the screen the technician is left on.
 */
function JobRemoved({ inspectionId }: { inspectionId: string }) {
  return (
    <BelowHeader className="bg-background">
      {jobHeader}
      <RefusedWritesCard className="mx-5 mt-2" inspectionId={inspectionId} />
      <View className="mx-5 mt-2 items-center gap-3 rounded-2xl bg-card p-6">
        <View className="h-12 w-12 items-center justify-center rounded-xl bg-muted">
          <CalendarXIcon size={22} className="text-muted-foreground" />
        </View>
        <Text className="text-center text-lg font-bold text-foreground">This job is off your schedule</Text>
        <Text className="text-center text-sm leading-relaxed text-muted-foreground">
          It was cancelled, or given to someone else. There is nothing to do here.
        </Text>
        <Button
          className="mt-2 self-stretch"
          label="Back to my jobs"
          onPress={() => router.replace('/(app)/(tabs)/(jobs)/inspections')}
        />
      </View>
    </BelowHeader>
  );
}

export default function JobScreen() {
  const { id = '' } = useLocalSearchParams<{ id: string }>();
  const inspection = useInspection(id);
  const rooms = useRooms(id);
  const actions = useInspectionActions(id);
  const theme = useThemeColors();
  const officeNotes = useOfficeNotes(id);
  const pull = usePullToRefresh([inspection.refetch, rooms.refetch, officeNotes.refetch]);
  const [noAccessOpen, setNoAccessOpen] = useState(false);
  /** The service whose "Not done" was tapped, while its note is written. */
  const [notDoneFor, setNotDoneFor] = useState<(JobTask & { key: ReportableVisitService }) | null>(null);
  /** The report End job is about to submit, while the technician confirms it. */
  const [ending, setEnding] = useState<{ report: VisitServicesReport | null } | null>(null);
  const [closingComments, setClosingComments] = useState<ClosingComments>(EMPTY_CLOSING_COMMENTS);
  /** Null until written: the sheet starts from the note a job sent back already holds. */
  const [jobNote, setJobNote] = useState<string | null>(null);
  const [endError, setEndError] = useState<string | null>(null);
  // Up here with the other hooks, above the early return below.
  const running = inspection.data?.status === 'IN_PROGRESS' && !inspection.data.submittedAt;
  // Ticks only while this screen is in front. It stays mounted under every
  // area and camera screen of the visit, and re-rendered itself once a second
  // behind them for the whole of it.
  const focused = useIsFocused();
  const now = useSecondNow(running && focused);
  // Asked for while the technician reads the list, so the filters' camera
  // opens without waiting on it (the office, 2026-09-29).
  useFiltersArea(
    id,
    running && reportableServices(parseVisitDetails(inspection.data?.visitDetails)).includes('filterChange'),
  );

  /*
   * Before the copy it holds: a job cancelled, deleted in Jobber or given to
   * someone else is refused by the server, and the last copy would go on
   * offering Start job on it (the office, 2026-10-07).
   */
  if (isJobRemoved(inspection.error)) return <JobRemoved inspectionId={id} />;

  if (inspection.isLoading || !inspection.data) {
    return (
      <BelowHeader className="bg-background">
        {jobHeader}
        <DetailSkeleton sections={3} />
      </BelowHeader>
    );
  }

  const item = inspection.data;
  /*
   * A maintenance or pest control work order has its own screen (the office,
   * 2026-12-21): a repair walks no rooms and films nothing, and it was opening
   * this one. Everything below is the inspection's job, as it was.
   */
  if (inspectionIsWorkOrder(item.type))
    return (
      <>
        <Stack.Screen options={{ title: 'Visit', headerRight: () => <HomeButton /> }} />
        <WorkOrderVisit item={item} onRemoved={() => void inspection.refetch()} pull={pull} />
      </>
    );
  const roomList = rooms.data ?? [];
  const completedRooms = roomList.filter((room) => {
    const { status } = deriveAreaStatus(room);
    return status === 'COMPLETED' || status === 'SKIPPED';
  }).length;
  // Submitted, video still on its way from this phone: not completed until the
  // server has it, and End job waits for it, so the row says so.
  const sendingRooms = roomList.filter((room) => {
    const { status } = deriveAreaStatus(room);
    // A take filmed and not submitted goes too: End job queues it below.
    return status === 'UPLOADING' || status === 'PENDING_UPLOAD' || status === 'NOT_SUBMITTED';
  }).length;
  /** The job's list, as the office numbers it, from the visit's Details and its areas. */
  const tasks = jobTasks({
    visitDetails: item.visitDetails,
    inspectionType: item.type,
    report: item.servicesReport,
    areas: { completed: completedRooms, total: roomList.length, sending: sendingRooms },
  });
  const elapsed = jobElapsed(item, now);
  const status = inspectionStatusPresentation(item.status);

  /**
   * Straight in: the list and the running timer replace the button on the tap,
   * because the mutation draws the job as started before the server answers.
   */
  const startNow = () => {
    if (actions.start.isPending) return;
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => undefined);
    actions.start.mutate(new Date().toISOString(), {
      // Held on the phone is started: it is sent when it can, and the timer
      // runs meanwhile. Only a refusal is worth saying.
      onError: (error) => {
        if (error instanceof Error && error.name === 'QueuedOfflineError') return;
        // Not the connection: the job is no longer theirs. Asking for it again
        // draws the screen that says so.
        if (isJobRemoved(error)) {
          void inspection.refetch();
          return;
        }
        Alert.alert('The job did not start', 'Check the connection and press Start job again.');
      },
    });
  };
  /**
   * A job booked for a later day asks first (2026-12-17): a walk started on
   * the wrong job is filed under another property, and Jobber is told that
   * visit is done. Today's jobs, and ones still open from earlier days, start
   * on the tap as before.
   */
  const startJob = () => {
    if (actions.start.isPending) return;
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
  const toggle = (task: JobTask) => {
    if (isService(task)) actions.saveServices.mutate((current) => toggledService(current, task.key));
  };
  const open = (task: JobTask) => {
    if (task.kind === 'FILTERS') router.push(`/job-filters/${id}`);
    else if (task.kind === 'INSPECTION') router.push(`/job-inspection/${id}`);
  };

  /** The same rule the server runs, over the answers as they now stand, then the last confirmation. */
  const confirmEnd = (report: VisitServicesReport | null) => {
    const problems = jobChecklistProblems(item.visitDetails, report, item.type);
    if (problems.length) {
      Alert.alert('Not ready to end the job', problems[0]);
      return;
    }
    setEndError(null);
    setEnding({ report });
  };

  const endJob = () => {
    // Takes filmed for this job and never submitted are queued now, so they
    // have started by the time the job is sent; see `unsent-takes`. Their
    // areas already count as sending below (`planEndJob`).
    sendUnsentTakes({ reason: 'end-job', inspectionId: id });
    const plan = planEndJob(
      tasks,
      evaluateSubmissionGate(roomList, item.status),
      filterRulesFor(item.visitDetails, item.type),
    );
    const first = plan.blockers[0];
    if (first) {
      Alert.alert(first.title, first.message, [
        { text: 'Not now', style: 'cancel' },
        {
          text: first.opens === 'INSPECTION' ? 'Open the inspection' : 'Open the filters',
          onPress: () => router.push(first.opens === 'INSPECTION' ? `/job-inspection/${id}` : `/job-filters/${id}`),
        },
      ]);
      return;
    }
    /*
     * Anything left unticked goes as not done, to be booked again -- never a
     * reason to stop (the office, 2026-09-29). Only in what End job sends, so
     * backing out of the confirmation leaves the job as it was.
     */
    confirmEnd(
      withUntickedNotDone(
        item.servicesReport,
        plan.unticked.filter(isService).map((task) => task.key),
      ),
    );
  };

  const noteDraft = jobNote ?? item.servicesReport?.notes ?? '';

  const submit = () => {
    if (!ending) return;
    setEndError(null);
    // Rooms whose video is still on its way go with the job (2026-11-14); the
    // technician is told the app still has to send them.
    const stillSending = sendingRooms;
    actions.complete.mutate(
      {
        servicesReport: withJobNote(ending.report, noteDraft) ?? undefined,
        closingComments: asksClosingComments(item.type) ? closingCommentsToSend(closingComments) : undefined,
      },
      {
        onSuccess: () => {
          setEnding(null);
          setClosingComments(EMPTY_CLOSING_COMMENTS);
          setJobNote(null);
          Alert.alert('Job ended', jobEndedMessage(stillSending), [
            { text: 'Done', onPress: () => router.replace('/(app)/(tabs)/(jobs)/inspections') },
          ]);
        },
        onError: (error) =>
          setEndError(error instanceof Error ? error.message : 'The job could not be ended. Try again.'),
      },
    );
  };

  // The job as End job will send it, for the sheet's summary.
  const endingTasks = ending
    ? jobTasks({
        visitDetails: item.visitDetails,
        inspectionType: item.type,
        report: ending.report,
        areas: { completed: completedRooms, total: roomList.length, sending: sendingRooms },
      })
    : tasks;

  return (
    <View className="flex-1 bg-background">
      {jobHeader}
      <ScrollView
        className="flex-1"
        // Under the transparent bar, scrolled clear of it by the system.
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={{ paddingBottom: 150 }}
        showsVerticalScrollIndicator={false}
        refreshControl={<RefreshControl refreshing={pull.refreshing} onRefresh={pull.onRefresh} tintColor={theme.primary} />}
      >
        <View className="mx-5 mt-2 gap-3 rounded-2xl bg-card p-5">
          <View className="flex-row items-start gap-3">
            <View className="h-11 w-11 items-center justify-center rounded-xl bg-primary/10">
              <MapPinIcon size={20} className="text-primary" />
            </View>
            <View className="min-w-0 flex-1">
              <Text className="text-lg font-bold text-foreground">{item.property.address}</Text>
              {/* The kind of visit, first: an HVAC job and a move-out share an address and nothing else. */}
              <Text className="text-sm font-semibold text-primary">
                {INSPECTION_TYPE_LABEL[item.type] ?? item.type.replaceAll('_', ' ')}
                {/* Jobber's job number, as the office calls the visit on the phone (2026-11-06). */}
                {item.jobNumber ? <Text className="font-normal text-muted-foreground">{` · Job #${item.jobNumber}`}</Text> : null}
              </Text>
              <Text className="text-sm text-muted-foreground">
                {item.unitName ?? 'Entire property'} · {item.property.cityStateZip}
              </Text>
            </View>
            <View className={`rounded-full px-3 py-1 ${INSPECTION_STATUS_TONE_CLASS[status.tone].bg}`}>
              <Text className={`text-xs font-semibold ${INSPECTION_STATUS_TONE_CLASS[status.tone].text}`}>
                {status.label}
              </Text>
            </View>
          </View>

          <View className="flex-row items-center gap-1.5">
            <ClockIcon size={14} className="text-muted-foreground" />
            {/* The window only when the office booked one: `scheduledAt` is a date. */}
            <Text className="text-xs text-muted-foreground">
              {/* `formatVisitDay`, which reads the date column as the date it
                  is. Formatting it in the phone's zone printed Oct 6 in Texas
                  for a visit booked on Oct 7. */}
              {formatVisitDay(item.scheduledAt)}
              {formatVisitWindow(item) ? ` · ${formatVisitWindow(item)}` : ''}
            </Text>
          </View>

          {/* The time tracker: from the server's Start job stamp, to the second while it runs. */}
          {elapsed !== null ? (
            running ? (
              <View
                accessibilityLabel={`Timer running, ${formatWorked(elapsed / 60_000)} so far`}
                className="flex-row items-center gap-2 self-start rounded-full bg-chart-2/15 px-3 py-1.5"
              >
                <ClockIcon size={16} className="text-chart-2" />
                {/* Tabular digits, so the tracker does not jitter as the seconds change. */}
                <Text className="text-base font-bold text-chart-2" style={{ fontVariant: ['tabular-nums'] }}>
                  {formatTimer(elapsed)}
                </Text>
              </View>
            ) : (
              <View className="flex-row items-center gap-1.5">
                <CheckCircle2Icon size={14} className="text-chart-3" />
                <Text className="text-xs font-semibold text-chart-3">Took {formatWorked(elapsed / 60_000)}</Text>
              </View>
            )
          ) : null}

          {/* Why the office sent this back, styled as something to act on. */}
          {item.reopenReason ? (
            <View className="rounded-xl border border-chart-4/30 bg-chart-4/10 p-3">
              <Text className="text-xs font-semibold uppercase tracking-wide text-chart-4">Sent back by the office</Text>
              <Text className="mt-1 text-sm leading-relaxed text-foreground">{item.reopenReason}</Text>
            </View>
          ) : null}
          {item.propertyNotes ? (
            <View className="rounded-xl bg-muted p-3">
              <Text className="text-xs leading-relaxed text-muted-foreground">{item.propertyNotes}</Text>
            </View>
          ) : null}
        </View>

        {/* What this phone saved and the server refused, above the work it belongs to. */}
        <RefusedWritesCard className="mx-5 mt-5" inspectionId={id} />

        {/* The job's list: what is booked before the start, the work itself after it. */}
        <JobTasksCard
          className="mx-5 mt-5"
          mode={item.status === 'SCHEDULED' ? 'preview' : item.status === 'IN_PROGRESS' ? 'working' : 'done'}
          onOpen={open}
          onNotDone={(task) => {
            if (isService(task)) setNotDoneFor(task);
          }}
          onToggle={toggle}
          tasks={tasks}
        />

        {/* What was taken from the truck for this job; nothing where the office keeps no truck for this technician. */}
        <JobMaterialsCard className="mx-5 mt-5" inspectionId={id} onOpen={() => router.push(`/job-stock/${id}`)} />

        {/* The office's notes: the filters to bring and who to call, then its file on the property. */}
        <VisitDetailsCard className="mx-5 mt-5" details={item.visitDetails} title={item.visitTitle} />
        {/* Every note the office left on the job (2026-12-29). */}
        <OfficeNotesCard className="mx-5 mt-5" notes={officeNotes.notes} />
        <JobFileCard className="mx-5 mt-5" file={item.onFile} lastVisit={item.lastVisit} />
      </ScrollView>

      <View className="absolute bottom-0 left-0 right-0 border-t border-border bg-background px-5 pb-8 pt-3">
        {/* The way out of a job nobody can get into: quiet, under the work itself. */}
        {item.status === 'SCHEDULED' || item.status === 'IN_PROGRESS' ? (
          <Pressable
            accessibilityHint="Ends this job and asks the office to book it again"
            accessibilityLabel="Could not get in"
            accessibilityRole="button"
            className="mb-2 min-h-9 items-center justify-center rounded-lg py-1.5 active:opacity-70"
            onPress={() => setNoAccessOpen(true)}
          >
            <Text className="text-xs font-semibold text-muted-foreground">Could not get in?</Text>
          </Pressable>
        ) : null}
        {item.status === 'SCHEDULED' ? (
          <Pressable
            accessibilityLabel="Start job"
            accessibilityRole="button"
            className="min-h-12 items-center justify-center rounded-xl bg-primary py-3.5 active:scale-[0.98]"
            onPress={startJob}
          >
            <View className="flex-row items-center gap-2">
              <PlayCircleIcon size={20} className="text-primary-foreground" />
              <Text className="text-base font-bold text-primary-foreground">Start job</Text>
            </View>
          </Pressable>
        ) : item.status === 'IN_PROGRESS' ? (
          <Pressable
            accessibilityHint="Submits the job to the office once everything is done"
            accessibilityLabel="End job"
            accessibilityRole="button"
            className="min-h-12 items-center justify-center rounded-xl bg-primary py-3.5 active:scale-[0.98]"
            onPress={endJob}
          >
            <View className="flex-row items-center gap-2">
              <FlagIcon size={18} className="text-primary-foreground" />
              <Text className="text-base font-bold text-primary-foreground">End job</Text>
            </View>
          </Pressable>
        ) : (
          // Every remaining status, and they do not all mean the same thing: a
          // follow-up is not finished work.
          (() => {
            const needsAttention = status.tone === 'attention';
            const StatusIcon = needsAttention ? AlertTriangleIcon : CheckCircle2Icon;
            return (
              <View className="flex-row items-center gap-3 rounded-xl bg-card p-4">
                <StatusIcon size={22} className={needsAttention ? 'text-destructive' : 'text-chart-3'} />
                <View className="flex-1">
                  <Text className="text-sm font-semibold text-foreground">
                    {needsAttention ? 'Follow-up Needed' : item.status === 'COMPLETED' ? 'Job Complete' : 'Submitted to Office'}
                  </Text>
                  <Text className="text-xs text-muted-foreground">
                    {needsAttention
                      ? 'The office has asked for another visit. They will reopen this when it is ready for you.'
                      : item.status === 'COMPLETED'
                        ? 'All approved evidence remains available for review'
                        : 'Your job is in. Nothing further is needed from you unless the office reopens it.'}
                  </Text>
                </View>
              </View>
            );
          })()
        )}
      </View>

      <NotDoneSheet
        initial={notDoneFor ? item.servicesReport?.services[notDoneFor.key] : undefined}
        onClose={() => setNotDoneFor(null)}
        onSave={({ reason, reschedule }) => {
          const service = notDoneFor?.key;
          setNotDoneFor(null);
          if (service)
            actions.saveServices.mutate((current) =>
              withServiceAnswer(current, service, { done: false, reason, reschedule }),
            );
        }}
        title={notDoneFor?.title ?? ''}
        visible={Boolean(notDoneFor)}
      />

      <EndJobSheet
        busy={actions.complete.isPending}
        comments={asksClosingComments(item.type) ? { draft: closingComments, onChange: setClosingComments } : undefined}
        error={endError}
        note={{ draft: noteDraft, onChange: setJobNote }}
        onClose={() => setEnding(null)}
        onEnd={submit}
        tasks={endingTasks}
        took={formatWorked((elapsed ?? 0) / 60_000)}
        visible={Boolean(ending)}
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
