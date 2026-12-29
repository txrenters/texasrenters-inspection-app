import { useIsFocused } from '@react-navigation/native';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect } from 'react';
import { Alert } from 'react-native';
import type { ReportableVisitService, TechnicianTask, TechnicianTasks, VisitServicesReport } from '@texasrenters/shared';

import type {
  DemoRole,
  FindingStatus,
  Inspection,
  InspectionRoom,
  InspectionStatus,
  LocalMedia,
  UploadItem,
} from '../domain/models';
import { isDemoMode } from '../config/environment';
import { roomRecordingStillUploading } from '../media/room-recording-upload';
import { repositories } from '../repositories';
import { QueuedOfflineError, subscribeToStockQueue } from '../repositories/api/offline-writes';
import { checklistAnswerOptions, withPendingAnswers } from './checklist-answers';
import type { ClosingComments } from '../utils/closing-comments';
import type { PendingSlip } from '../utils/job-stock';
import type { PendingAsk } from '../utils/truck-stock';
import type { PendingCount } from '../utils/truck-count';
import { FIELD_ACTIVE_STATUSES } from '../utils/inspection-status';
// Do not import the device store here. This module is inside the `repositories`
// import graph, and adding `useDemoStore` left the binding undefined at
// evaluation time — the app crashed on launch with
// `Property 'useDemoStore' doesn't exist`. Screens that need live device state
// import it themselves; see `useLiveUploadProgress`.
import type {
  AddAreaInput,
  FindingKind,
  InspectionListFilters,
  TaskPhotoToSend,
  UpdateAreaInput,
} from '../repositories/contracts';
// Safe where the store was not: this pulls in only `auth/session` and
// `demo-storage`, both of which `offline-record-cache` already loads on the way
// into `repositories`, so nothing new joins the cycle.
import { clearQueryCache } from '../storage/query-cache-persistence';
import { dismissWriteRefusals, readWriteRefusals, subscribeToWriteRefusals } from '../storage/write-refusals';

import {
  beginIntent,
  cancelQueries,
  completeIntent,
  failIntent,
  mergeEntity,
  patchEntity,
  verifyQueries,
} from './state-consistency';

/**
 * How the job's checklist is changed: the next report, or how to reach it.
 *
 * The function form is the safe one. It is applied when the save actually runs
 * rather than when the tap happened, so an answer worked out while an earlier
 * save was still in flight builds on that one instead of overwriting it.
 */
export type ServicesReportUpdate =
  | VisitServicesReport
  | ((current: VisitServicesReport | null) => VisitServicesReport);

// Socket events, push notifications, app foreground, and mutations are the primary refresh paths.
// This minute-level poll is only a bounded safety net when realtime delivery is interrupted.
const assignmentRefreshInterval = process.env.NODE_ENV === 'test' ? false : 60_000;

/**
 * Alerts and reminders need every open assignment in one go, not a page.
 *
 * 100 is the server's maximum page size. A technician holding more than a
 * hundred *simultaneously open* inspections is not a real caseload, so this is
 * a single request in practice — unlike the 25 it replaces, which a normal
 * week's history exceeded.
 */
const ACTIVE_INSPECTION_PAGE_SIZE = 100;

export const queryKeys = {
  dayRoute: ['day-route'] as const,
  /**
   * Keep the root string in step with `NEVER_PERSISTED_QUERY_ROOTS` in
   * `src/storage/query-cache-persistence.ts`. Both of these describe where
   * somebody is *right now*; restored from disk an hour later they are not
   * stale, they are wrong, and they would steer a technician to a stop they
   * have already finished.
   */
  navigationLeg: (toStopId: string) => ['navigation-leg', toStopId] as const,
  mapSession: (mapType: string, theme: string, traffic: boolean) =>
    ['map-session', mapType, theme, traffic] as const,
  all: [] as const,
  demoUsers: ['demoUsers'] as const,
  currentUser: ['currentUser'] as const,
  technicianHome: ['technicianHome'] as const,
  dashboard: ['dashboard'] as const,
  inspections: (filters: object = {}) => ['inspections', filters] as const,
  inspectionsRoot: ['inspections'] as const,
  /** Under the `inspections` root, so a refresh of the lists refreshes the calendar's dots. */
  jobDays: (range: object) => ['inspections', 'days', range] as const,
  inspection: (id: string) => ['inspection', id] as const,
  inspectionContext: (id: string) => ['inspection', id, 'context'] as const,
  inspectionReport: (id: string) => ['inspection', id, 'report'] as const,
  roomsRoot: ['inspectionRooms'] as const,
  rooms: (id: string) => ['inspectionRooms', id] as const,
  roomRoot: ['room'] as const,
  room: (id: string) => ['room', id] as const,
  media: (roomId: string) => ['media', roomId] as const,
  /** Its own root: under `inspection` every refresh of the job would ask again. */
  filtersArea: (inspectionId: string) => ['filters-area', inspectionId] as const,
  /**
   * Rooted so the upload runner can refresh every area's photo list at once.
   *
   * The runner invalidated `roomRoot` — `['room']` — and stopped there, on the
   * reasonable-looking assumption that it covered an area's photographs too. It
   * does not: react-query matches a key by prefix, and `['room']` is not a
   * prefix of `['roomPhotos', id]`. Nothing else invalidated this key anywhere
   * in the app, so an uploaded photograph never reached the screen that gates
   * completion on it — the badge read "1 photo saved" off the room record while
   * the gate below it read zero off this one.
   */
  roomPhotosRoot: ['roomPhotos'] as const,
  roomPhotos: (roomId: string) => ['roomPhotos', roomId] as const,
  roomChecklist: (roomId: string) => ['roomChecklist', roomId] as const,
  /** What the office has asked this technician to go back for, on every job. */
  openEvidenceRequests: ['evidenceRequests', 'open'] as const,
  /** The same, for one job: read on its areas. */
  evidenceRequests: (inspectionId: string) => ['evidenceRequests', inspectionId] as const,
  property: (id: string) => ['property', id] as const,
  floorPlan: (id: string) => ['floorPlan', id] as const,
  uploads: ['uploads'] as const,
  findingsRoot: ['findings'] as const,
  // `kind` is part of the key: defects and summaries come from the same
  // endpoint, and sharing a key would let one overwrite the other's cache.
  findings: (inspectionId?: string, kind: FindingKind = 'DEFECTS') =>
    ['findings', inspectionId ?? 'all', kind] as const,
  finding: (id: string) => ['finding', id] as const,
  findingForInspection: (id: string, inspectionId?: string) =>
    ['finding', id, inspectionId ?? ''] as const,
  /** A job's materials: what is in the truck and what was recorded for it. */
  jobStock: (inspectionId: string) => ['jobStock', inspectionId] as const,
  /** What this phone itself holds for the job: slips not yet sent, and ones the server refused. */
  jobStockLocal: (inspectionId: string) => ['jobStockLocal', inspectionId] as const,
  refusedWritesRoot: ['refusedWrites'] as const,
  refusedWrites: (inspectionId: string) => ['refusedWrites', inspectionId] as const,
  truckCounts: ['truckCounts'] as const,
  truckCountLocal: (countId: string) => ['truckCountLocal', countId] as const,
  truckCountRefusals: ['truckCountLocal', 'refusals'] as const,
  myTrucks: ['myTrucks'] as const,
  myTruckLocal: ['myTruckLocal'] as const,
  /** The Schedule's tasks, a Texas day at a time. Rooted so a change to one task refreshes every day's list. */
  tasksRoot: ['tasks'] as const,
  tasks: (day: string) => ['tasks', day] as const,
  /** Its own root: `['tasks']` is not a prefix of it, so a list refresh does not ask for every open task again. */
  task: (taskId: string) => ['task', taskId] as const,
  /** A Start this phone holds for the task and the server has not had. */
  taskHeldStart: (taskId: string) => ['taskHeldStart', taskId] as const,
};

export function useDemoUsers() {
  return useQuery({
    queryKey: queryKeys.demoUsers,
    queryFn: () => repositories.auth.listDemoUsers(),
    enabled: isDemoMode,
  });
}
export function useCurrentUser() {
  return useQuery({
    queryKey: queryKeys.currentUser,
    queryFn: () => repositories.auth.currentUser(),
  });
}
export function useDemoLogin() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (role: DemoRole) => repositories.auth.signIn(role),
    onSuccess: (user) => client.setQueryData(queryKeys.currentUser, user),
  });
}
export function useApiLogin() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({
      email,
      password,
      takeOver,
    }: {
      email: string;
      password: string;
      /** Ends the session on the technician's other device. Asked for, never assumed. */
      takeOver?: boolean;
    }) => repositories.auth.signInWithPassword(email.trim(), password, takeOver === true),
    onSuccess: (user) => client.setQueryData(queryKeys.currentUser, user),
  });
}
export function useRequiredPasswordChange() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (password: string) => repositories.auth.changeRequiredPassword(password),
    onSuccess: () => client.clear(),
  });
}
export function useSignOut() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async () => {
      // Before signing out, not after: the stored snapshot is keyed by user id,
      // and once the session is gone there is no key to erase it with. Leaving
      // it would hand the technician a stale assignment list on next sign-in.
      await clearQueryCache();
      await repositories.auth.signOut();
    },
    onSuccess: () => client.clear(),
  });
}
export function usePasswordReset() {
  return useMutation({
    mutationFn: (email: string) => repositories.auth.resetPassword(email.trim()),
  });
}
/**
 * The technician's own day, ordered from where they are now.
 *
 * Refetched while the app is in front, because the route is measured from a
 * live position and the remaining order changes as they drive. Not in the
 * background: re-planning a route nobody is looking at spends battery on a
 * handset that is also filming video all day.
 */
export function useDayRoute() {
  return useQuery({
    queryKey: queryKeys.dayRoute,
    queryFn: () => repositories.inspections.route(),
    refetchInterval: 2 * 60_000,
    refetchIntervalInBackground: false,
    // A failed route is not worth hammering: the technician still has the
    // stops, they are simply unordered.
    retry: 1,
  });
}

/**
 * The basemap's tile URL and the attribution that must be shown with it.
 *
 * Held for an hour because the underlying Google session token lasts a
 * fortnight and is minted on the server — this query exists to carry the
 * *bearer* token alongside it, and that is what actually goes stale. Refetching
 * on focus would re-read the keychain every time the technician comes back to
 * the screen at a red light, for a value that has not changed.
 *
 * Null is a legitimate answer, not an error: demo mode has no backend, and a
 * missing basemap degrades to the route drawn on a plain surface rather than to
 * a broken screen.
 */
export function useMapSession(options: {
  mapType: 'roadmap' | 'satellite' | 'terrain';
  theme: 'light' | 'dark';
  traffic: boolean;
  enabled?: boolean;
}) {
  return useQuery({
    queryKey: queryKeys.mapSession(options.mapType, options.theme, options.traffic),
    queryFn: () =>
      repositories.inspections.mapSession({
        mapType: options.mapType,
        theme: options.theme,
        traffic: options.traffic,
      }),
    enabled: options.enabled ?? true,
    staleTime: 60 * 60_000,
    refetchOnWindowFocus: false,
    retry: 1,
  });
}
export function useDashboard() {
  return useQuery({
    queryKey: queryKeys.dashboard,
    queryFn: () => repositories.inspections.dashboard(),
    refetchInterval: assignmentRefreshInterval,
    refetchIntervalInBackground: false,
  });
}
/**
 * One page of inspections at a time, filtered by the server.
 *
 * `useInfiniteQuery` rather than `useQuery` because the list is unbounded: the
 * server orders oldest-first, so a single fixed page showed the twenty-five
 * oldest records and nothing else — newly scheduled work simply never appeared.
 *
 * The filters are part of the key, so each chip keeps its own pages and
 * switching back to one does not refetch from scratch.
 */
export function useInspectionPages(
  filters: InspectionListFilters = {},
  {
    keepPrevious = true,
    enabled = true,
  }: {
    /**
     * Show the last answer while a new one loads. Right for a search being
     * typed; wrong for a new day, where yesterday's jobs under today's heading
     * would be a lie -- the Jobs calendar turns it off and prefetches instead.
     */
    keepPrevious?: boolean;
    enabled?: boolean;
  } = {},
) {
  return useInfiniteQuery({
    queryKey: queryKeys.inspections(filters),
    queryFn: ({ pageParam }) => repositories.inspections.listPage({ ...filters, page: pageParam }),
    initialPageParam: 1,
    // Driven by the server's own totalPages rather than "did I get a full
    // page", which mis-detects the end whenever the total is an exact multiple
    // of the page size.
    getNextPageParam: (last) => (last.page < last.totalPages ? last.page + 1 : undefined),
    refetchInterval: assignmentRefreshInterval,
    refetchIntervalInBackground: false,
    placeholderData: keepPrevious ? (previous) => previous : undefined,
    enabled,
  });
}

/**
 * Loads a list's first page ahead of the technician asking for it, so the
 * calendar's next and previous day open instantly. Same key and loader as
 * `useInspectionPages`, so the prefetched page is the one the list then reads.
 */
export function usePrefetchInspectionPages() {
  const client = useQueryClient();
  return useCallback(
    (filters: InspectionListFilters) =>
      client.prefetchInfiniteQuery({
        queryKey: queryKeys.inspections(filters),
        queryFn: ({ pageParam }) =>
          repositories.inspections.listPage({ ...filters, page: pageParam as number }),
        initialPageParam: 1,
        staleTime: 30_000,
      }),
    [client],
  );
}

/**
 * How many jobs each day holds, for the dots on the Jobs calendar. Kept under
 * the `inspections` root, so whatever refreshes the lists refreshes the dots.
 */
export function useJobDays(range: {
  from: string;
  to: string;
  statuses?: readonly InspectionStatus[];
}) {
  return useQuery({
    queryKey: queryKeys.jobDays(range),
    queryFn: () => repositories.inspections.jobDays(range),
    refetchInterval: assignmentRefreshInterval,
    refetchIntervalInBackground: false,
    placeholderData: (previous) => previous,
  });
}

/**
 * How many of today's jobs are assigned and not yet started, for the tab badge.
 *
 * Asks for a single row and reads the server's `total` rather than counting a
 * page. A badge is a count, so it must not be the length of whatever happened
 * to be fetched — that is the bug the list itself had, and on a badge it would
 * silently cap at the page size.
 *
 * SCHEDULED only. IN_PROGRESS is work the technician has already picked up and
 * knows about; badging it would leave a number sitting there all day with
 * nothing to act on, which is how people learn to ignore badges.
 *
 * Today only (2026-10-07). It counted every assigned job on any date -- next
 * month's included -- so the number on the tab matched nothing the Jobs
 * calendar, which opens on today, ever showed.
 */
export function useAssignedInspectionCount() {
  const filters = { statuses: ['SCHEDULED'] as const, pageSize: 1, dueToday: true };
  return useQuery({
    queryKey: queryKeys.inspections({ ...filters, view: 'badge' }),
    queryFn: () => repositories.inspections.listPage({ ...filters }),
    select: (page) => page.total,
    refetchInterval: assignmentRefreshInterval,
    refetchIntervalInBackground: false,
    placeholderData: (previous) => previous,
  });
}

/**
 * The work the technician still owns — SCHEDULED and IN_PROGRESS.
 *
 * Alerts and reminder scheduling both want exactly this set and nothing else,
 * and both were reading the unfiltered list. That list is oldest-first and was
 * capped at twenty-five, so a technician with enough history got alerts and
 * device reminders computed over records that were mostly finished work, while
 * the newly scheduled inspections those features exist for had fallen off the
 * end. Asking the server for the statuses that matter fixes the truncation and
 * the relevance at once.
 */
export function useActiveInspections() {
  const filters = activeInspectionFilters();
  return useQuery({
    queryKey: queryKeys.inspections(filters),
    queryFn: () => repositories.inspections.list(filters),
    refetchInterval: assignmentRefreshInterval,
    refetchIntervalInBackground: false,
    placeholderData: (previous) => previous,
  });
}
const activeInspectionFilters = () => ({ statuses: FIELD_ACTIVE_STATUSES, pageSize: ACTIVE_INSPECTION_PAGE_SIZE });
/**
 * The same open jobs as the phone holds them now, for a press that must not
 * wait on the network. The reminders keep that list fresh app-wide, so this
 * neither fetches nor redraws the screen that asks. Empty until it has loaded.
 */
export function useHeldActiveInspections(): () => Inspection[] {
  const client = useQueryClient();
  return useCallback(
    () => client.getQueryData<Inspection[]>(queryKeys.inspections(activeInspectionFilters())) ?? [],
    [client],
  );
}
export function useInspection(id: string) {
  return useQuery({
    queryKey: queryKeys.inspection(id),
    queryFn: () => repositories.inspections.get(id),
    enabled: Boolean(id),
  });
}
export function useInspectionContext(id: string) {
  return useQuery({
    queryKey: queryKeys.inspectionContext(id),
    queryFn: () => repositories.inspections.context(id),
    enabled: Boolean(id),
  });
}
export function useInspectionReport(id: string) {
  return useQuery({
    queryKey: queryKeys.inspectionReport(id),
    queryFn: () => repositories.inspections.report(id),
    enabled: Boolean(id),
    /**
     * Polls only while an area is still being analyzed.
     *
     * Submission waits on that, and waiting is only reasonable if the screen
     * releases itself. Without this the technician would sit on "Waiting for AI
     * analysis" until they thought to pull-to-refresh, which reads as a stuck
     * gate rather than a pipeline that finishes in seconds.
     *
     * Stops as soon as nothing is pending, so a report sitting open does not
     * poll the backend indefinitely.
     */
    refetchInterval: (query) =>
      query.state.data?.rooms.some((room) => room.analysisPending) ? 5_000 : false,
    refetchIntervalInBackground: false,
  });
}
export function useInspectionActions(id: string) {
  const client = useQueryClient();
  const refresh = () =>
    verifyQueries(client, [
      queryKeys.inspection(id),
      queryKeys.inspectionContext(id),
      queryKeys.inspectionsRoot,
      queryKeys.dashboard,
    ]);
  const action = <Variables = void>(
    state: 'PROCESSING',
    request: (variables: Variables) => Promise<Awaited<ReturnType<typeof repositories.inspections.start>>>,
    /**
     * What the job looks like once the request lands, drawn before it does.
     * Held as the intent's shadow too, so a list refetch that races the
     * request cannot put the old job back on screen.
     */
    optimistic?: (variables: Variables) => Record<string, unknown>,
  ) => ({
    mutationFn: request,
    onMutate: async (variables: Variables) => {
      await cancelQueries(client, [queryKeys.inspection(id), queryKeys.inspectionsRoot]);
      const patch = optimistic?.(variables);
      const operation = beginIntent(id, state, patch);
      patchEntity(client, queryKeys.all, id, patch ?? {}, { state, operationId: operation });
      return { operation };
    },
    onSuccess: (
      inspection: Awaited<ReturnType<typeof repositories.inspections.start>>,
      _variables: Variables,
      context?: { operation: string },
    ) => {
      if (!context || !completeIntent(id, context.operation, inspection)) return;
      mergeEntity(client, queryKeys.all, inspection, context.operation);
      client.setQueryData(queryKeys.inspection(id), inspection);
      void refresh();
    },
    onError: (error: unknown, _variables: Variables, context?: { operation: string }) => {
      /*
       * Saved on the phone, to be sent when it can: what was drawn is what
       * will be, so it stays. The guard keeps it over a refetch for its usual
       * spell, and the repository reads a saved start into every copy of the
       * job after that (`withSavedStarts`). Rolling it back told a technician
       * whose start was safely kept that it "did not start".
       */
      if (optimistic && error instanceof QueuedOfflineError) {
        if (context) completeIntent(id, context.operation, undefined);
        void refresh();
        return;
      }
      if (context) failIntent(id, context.operation);
      void refresh();
    },
  });
  /** This job's checklist answers still pending, the one finishing included. */
  const servicesWaiting = () =>
    client
      .getMutationCache()
      .getAll()
      .filter((mutation) => mutation.options.scope?.id === `job-services:${id}` && mutation.state.status === 'pending')
      .length;
  return {
    /**
     * Start job, shown as started the moment it is pressed (the office,
     * 2026-09-29: the confirmation was redundant and the start must be smooth).
     *
     * Takes the moment it was pressed, which is both what is drawn and what is
     * sent, so the timer never jumps when the server answers. The start is
     * saved on the phone before it is sent, and survives the app being closed
     * or the signal going (`sendSavedFirst`). Only a refusal puts the scheduled
     * job back, and the screen says so.
     */
    start: useMutation(
      action<string>(
        'PROCESSING',
        (startedAt) => repositories.inspections.start(id, startedAt),
        (startedAt) => ({ status: 'IN_PROGRESS', startedAt }),
      ),
    ),
    // The services report rides with the submission, so the note to Jobber and
    // "submitted" are written by the same request -- and so do an HVAC
    // report's closing comments.
    complete: useMutation(
      action<{ servicesReport?: VisitServicesReport; closingComments?: Partial<ClosingComments> } | undefined>(
        'PROCESSING',
        (input) => repositories.inspections.complete(id, input?.servicesReport, input?.closingComments),
      ),
    ),
    /**
     * A tick on the job's checklist.
     *
     * Takes either the report to save or, preferably, a function from the job's
     * current report to the next one — see `saveServices` below for why the
     * function form is the one that cannot lose an answer.
     *
     * Not wrapped in `action`, which puts the job into PROCESSING while it
     * runs: a technician ticking pest control is not waiting on the job's
     * state, and flashing "Processing" on the whole job for each tick would
     * read as something going wrong. The answer is written straight into the
     * cached job so the checklist redraws at once, held or sent.
     */
    saveServices: useMutation({
      /**
       * One at a time, per job.
       *
       * The checklist is stored as one document, so two answers sent at once
       * would each carry the report as it was when that tap happened and the
       * later reply would drop the earlier answer. A scope makes the second
       * wait, and it then reads the cache the first one wrote.
       */
      scope: { id: `job-services:${id}` },
      /**
       * An updater, not a report -- and that distinction is still the fix for
       * the lost answer.
       *
       * The scope only serialised the *sending*. Each caller still built its
       * payload from the job as it stood when the screen last rendered, so two
       * taps close together both started from the same report and the second
       * overwrote the first: photograph a filter, add another straight after,
       * and the photograph was gone. Answering `(current) => next` means the
       * second answer is worked out from the job as it then is.
       *
       * **The resolving and the optimistic write belong in `onMutate`, not in
       * `mutationFn`, and that correction is what makes an added filter appear
       * at once.** The note here used to claim a scoped mutation "runs both at
       * execute time". It does not. `onMutate` runs at execute time; the scope
       * gate sits *after* it, and `mutationFn` is not entered at all until the
       * mutation before it in the scope has settled (query-core `mutation.ts`
       * awaits `onMutate`, then `retryer.start()` calls `pause()` instead of
       * `run()` while `canRun()` is false).
       *
       * So with the write inside `mutationFn`, this happened, and the office
       * reported it on 2026-09-23: a technician photographs a filter -- the
       * camera fires this same scoped mutation and goes straight back -- then
       * taps Add while that PATCH is still in flight. The second mutation is
       * created and immediately paused, the optimistic write never runs, and no
       * row appears. Nothing is lost: the report is saved, so closing and
       * reopening the app showed it, which is exactly how it was described.
       *
       * `mutationFn` cannot read what `onMutate` returned -- in v5 its second
       * argument carries only `{client, meta, mutationKey}` -- so it reads the
       * cache, which is now the accumulator every queued tap has written to in
       * turn. Each request therefore still sends the report as it stands when
       * its turn comes.
       */
      onMutate: async (update: ServicesReportUpdate) => {
        await client.cancelQueries({ queryKey: queryKeys.inspection(id) });
        const current = client.getQueryData<Inspection>(queryKeys.inspection(id))?.servicesReport ?? null;
        const servicesReport = typeof update === 'function' ? update(current) : update;
        /**
         * Shown at once, before the server answers: pest control is a checkbox
         * now (the office, 2026-09-18), and a box that ticks half a second
         * after the tap reads as broken. A failure puts the server's copy back
         * (`refresh` below).
         */
        client.setQueryData(queryKeys.inspection(id), (job?: Inspection) =>
          job ? { ...job, servicesReport } : job,
        );
      },
      mutationFn: async () => {
        const servicesReport =
          client.getQueryData<Inspection>(queryKeys.inspection(id))?.servicesReport ?? null;
        // `onMutate` has already written this, so an absent report means the
        // job itself was never in the cache -- there is nothing to send and
        // sending null would erase the checklist.
        if (!servicesReport) throw new Error('That job is not loaded, so its checklist was not saved.');
        return repositories.inspections.saveServices(id, servicesReport);
      },
      /**
       * The server's job -- but never its checklist while a later answer waits.
       *
       * Answers to one job go one at a time, so a reply can land while the next
       * tap is drawn but not yet sent. Drawing the reply's checklist then took
       * that tap off the screen, and its send, which reads the cache, went out
       * without it: score Clean, then Working, quickly, and Clean was all the
       * server heard (the office, 2026-09-30, on the checklist this replaced).
       * The last reply, with nothing behind it, is drawn whole -- it carries the
       * photographs the server has since matched.
       */
      onSuccess: (inspection) => {
        if (servicesWaiting() > 1) {
          client.setQueryData(queryKeys.inspection(id), (cached?: Inspection) =>
            cached ? { ...inspection, servicesReport: cached.servicesReport } : inspection,
          );
          return;
        }
        client.setQueryData(queryKeys.inspection(id), inspection);
        void refresh();
      },
      onError: (error: unknown) => {
        // Held on the device: the repository has already kept it and the
        // optimistic write above still stands, so the screen goes on showing
        // what was ticked rather than the answer springing back. A refusal
        // reads the server's copy -- unless another answer is still waiting.
        if (!(error instanceof QueuedOfflineError) && servicesWaiting() <= 1) void refresh();
      },
    }),
    /** The area a service's optional photographs are filed under, made on the first one. */
    serviceArea: useMutation({
      mutationFn: (service: ReportableVisitService) => repositories.inspections.serviceArea(id, service),
    }),
    /** Nobody let the technician in: the office books the whole visit again. */
    couldNotAccess: useMutation(
      action<string>('PROCESSING', (reason) => repositories.inspections.couldNotAccess(id, reason)),
    ),
  };
}
/**
 * The area a job's filter photograph is filed under, asked for before anyone
 * needs it.
 *
 * It was resolved on the first tap of Photograph, so the first photograph of
 * every job waited on a round trip before the camera opened (the office,
 * 2026-09-29). Asked for as soon as a started job with a filter change is on
 * screen instead, and kept: the server finds or creates it, so the answer never
 * changes for the job, and it is a system area nothing counts as a room.
 */
export function useFiltersArea(inspectionId: string, enabled: boolean) {
  return useQuery({
    queryKey: queryKeys.filtersArea(inspectionId),
    queryFn: () => repositories.inspections.filtersArea(inspectionId),
    enabled: Boolean(inspectionId) && enabled,
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: Number.POSITIVE_INFINITY,
  });
}
export function useRooms(inspectionId: string) {
  return useQuery({
    queryKey: queryKeys.rooms(inspectionId),
    queryFn: () => repositories.inspections.rooms(inspectionId),
    enabled: Boolean(inspectionId),
  });
}
/**
 * One area, drawn from the list the technician tapped it in while it loads.
 *
 * Opening an area showed a full-screen skeleton for a whole round trip -- and
 * the area screen is the most repeated tap in a job, once per area with fifteen
 * on an occupied inspection, plus again on every re-entry after the cache has
 * dropped it. The fetch is network-first (`cachedApiRecord` only falls back to
 * disk on a connection error), so a good signal still costs a blank screen and
 * a bad one costs seconds of it.
 *
 * The area is already in memory: the screen it was tapped from renders it out
 * of `roomsRoot`, parsed by the same schema through the same wrapper. So it is
 * shown at once and replaced the moment the real one lands.
 *
 * `placeholderData` rather than `initialData` deliberately: a placeholder is
 * never written into the cache and never persisted, so nothing downstream can
 * mistake the list's slightly older copy for the authority. The completion gate
 * re-evaluates as the real row arrives, and the server refuses a completion it
 * has no evidence for regardless.
 */
export function useRoom(roomId: string) {
  const client = useQueryClient();
  return useQuery({
    queryKey: queryKeys.room(roomId),
    queryFn: () => repositories.inspections.room(roomId),
    enabled: Boolean(roomId),
    placeholderData: () =>
      client
        .getQueriesData<InspectionRoom[]>({ queryKey: queryKeys.roomsRoot })
        .flatMap(([, rooms]) => rooms ?? [])
        .find((room) => room.id === roomId),
  });
}
/**
 * Photos the server holds for an area.
 *
 * Separate from the device snapshot store on purpose: that only knows about
 * captures made on this handset, so after a reinstall it would report zero
 * evidence for an area that is fully documented.
 */
export function useRoomPhotos(roomId: string) {
  return useQuery({
    queryKey: queryKeys.roomPhotos(roomId),
    queryFn: () => repositories.media.photosForRoom(roomId),
    enabled: Boolean(roomId),
  });
}
export function useRoomMedia(roomId: string) {
  return useQuery({
    queryKey: queryKeys.media(roomId),
    queryFn: () => repositories.media.listForRoom(roomId),
    enabled: Boolean(roomId),
  });
}
export function useProperty(id: string, enabled = true) {
  return useQuery({
    queryKey: queryKeys.property(id),
    queryFn: () => repositories.properties.get(id),
    enabled: Boolean(id) && enabled,
  });
}
export function useFloorPlan(propertyId: string) {
  return useQuery({
    queryKey: queryKeys.floorPlan(propertyId),
    queryFn: () => repositories.floorPlans.get(propertyId),
    enabled: Boolean(propertyId),
  });
}
/**
 * The uploads list as the server and the durable queue last reported it.
 *
 * Deliberately does **not** merge in live transfer progress. This module sits
 * inside the `repositories` import graph, and importing the device store here
 * left the binding undefined at evaluation time — the whole app crashed with
 * `Property 'useDemoStore' doesn't exist`. Screens that need live progress
 * merge it themselves; see `useLiveUploadProgress`.
 */
export function useUploads() {
  // Polled only by the screen in front. The Uploads and Settings tabs stay
  // mounted once visited, so an unfocused copy went on asking every five
  // seconds underneath the camera for the rest of the visit.
  const focused = useIsFocused();
  return useQuery({
    queryKey: queryKeys.uploads,
    queryFn: () => repositories.uploads.list(),
    subscribed: focused,
    refetchInterval: (state) => uploadsPollInterval(state.state.data),
    refetchIntervalInBackground: false,
  });
}

/**
 * How long a video may keep the uploads list polling after it was sent.
 *
 * Cloudflare's encode and the AI take minutes, not hours. Past this a video
 * still "processing" is stuck, not slow, and asking every five seconds will
 * not move it -- it only kept a phone's radio awake for good.
 */
export const UPLOAD_POLL_WINDOW_MS = 2 * 60 * 60_000;

/** Five seconds while a recent video is still being processed; otherwise none. */
export function uploadsPollInterval(
  uploads: readonly Pick<UploadItem, 'status' | 'processingStatus' | 'createdAt'>[] | undefined,
  now = Date.now(),
): number | false {
  return uploads?.some(
    (item) =>
      item.status === 'COMPLETED' &&
      !['READY_FOR_REVIEW', 'FAILED'].includes(item.processingStatus) &&
      now - Date.parse(item.createdAt) < UPLOAD_POLL_WINDOW_MS,
  )
    ? 5_000
    : false;
}
/** Defects only — the per-room narrative summary is a separate concern. */
export function useFindings(inspectionId?: string, pollWhileProcessing = false) {
  return useQuery({
    queryKey: queryKeys.findings(inspectionId, 'DEFECTS'),
    queryFn: () => repositories.findings.list(inspectionId, 'DEFECTS'),
    refetchInterval: (query) => (pollWhileProcessing && !query.state.data?.length ? 5_000 : false),
    refetchIntervalInBackground: false,
  });
}

/**
 * The AI's narrative summary for each room, keyed by room id.
 *
 * Stored server-side as a finding row, so it arrives through the same endpoint
 * with `kind=SUMMARIES`. Polls while analysis is still running so the summary
 * appears without the technician having to pull-to-refresh.
 */
export function useRoomSummaries(inspectionId?: string, pollWhileProcessing = false) {
  const query = useQuery({
    queryKey: queryKeys.findings(inspectionId, 'SUMMARIES'),
    queryFn: () => repositories.findings.list(inspectionId, 'SUMMARIES'),
    refetchInterval: (state) => (pollWhileProcessing && !state.state.data?.length ? 5_000 : false),
    refetchIntervalInBackground: false,
  });
  const byRoomId = new Map((query.data ?? []).map((finding) => [finding.roomId, finding]));
  return { ...query, byRoomId };
}
export function useFinding(id: string, inspectionId?: string) {
  return useQuery({
    queryKey: queryKeys.findingForInspection(id, inspectionId),
    queryFn: () => repositories.findings.get(id, inspectionId),
    enabled: Boolean(id),
  });
}

/**
 * What the office is waiting on, across every job (2026-12-12).
 *
 * No timer behind either of these: a request is announced over the socket and
 * by push (`TechnicianRealtimeProvider` re-reads both lists on any change to a
 * job), and they are read again whenever a screen showing them opens. The
 * Requests tab these replaced polled each minute for a list that was always
 * empty.
 */
export function useOpenEvidenceRequests() {
  return useQuery({
    queryKey: queryKeys.openEvidenceRequests,
    queryFn: () => repositories.inspections.openEvidenceRequests(),
  });
}

export function useEvidenceRequests(inspectionId: string) {
  return useQuery({
    queryKey: queryKeys.evidenceRequests(inspectionId),
    queryFn: () => repositories.inspections.evidenceRequests(inspectionId),
    enabled: Boolean(inspectionId),
  });
}

export function useResolveEvidenceRequest(inspectionId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (requestId: string) => repositories.inspections.resolveEvidenceRequest(requestId),
    // Off the area and off Home together: one answered request is gone from both.
    onSuccess: () =>
      Promise.all([
        client.invalidateQueries({ queryKey: queryKeys.evidenceRequests(inspectionId) }),
        client.invalidateQueries({ queryKey: queryKeys.openEvidenceRequests }),
      ]),
  });
}

export function useRoomChecklist(roomId: string) {
  const client = useQueryClient();
  return useQuery({
    queryKey: queryKeys.roomChecklist(roomId),
    // With every answer still being sent on top: a read must never draw the
    // server's copy from before them (`withPendingAnswers`).
    queryFn: async () =>
      withPendingAnswers(client, roomId, await repositories.inspections.roomChecklist(roomId)),
    enabled: Boolean(roomId),
    // Checklists change when an administrator edits them, not minute to minute.
    staleTime: 5 * 60_000,
  });
}

/**
 * Records how one checklist item was found: drawn on the tap, never taken back
 * by a reply, and sent one at a time per area -- see `checklistAnswerOptions`
 * for the three faults this replaced (the office, 2026-09-30: answers "cleared
 * out by itself" and were "gone" on coming back).
 *
 * Takes only what the tap changed (`{ itemId, patch }`), never a whole row built
 * from what was on screen: that is what lost the earlier of two quick taps.
 */
export function useRecordChecklistItem(roomId: string) {
  const client = useQueryClient();
  return useMutation(
    checklistAnswerOptions({
      client,
      key: queryKeys.roomChecklist(roomId),
      roomId,
      send: (itemId, assessment) => repositories.inspections.recordChecklistItem(roomId, itemId, assessment),
      onRefused: (error) =>
        Alert.alert(
          'That answer was not saved',
          error instanceof Error ? error.message : 'Answer it again in a moment.',
        ),
    }),
  );
}

/**
 * Corrects an area this technician added.
 *
 * Not optimistic, unlike a note: the server decides whether the area is theirs
 * to change, so showing a rename that may be refused would be a lie the screen
 * has to take back.
 */
export function useUpdateArea(inspectionId: string, roomId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: UpdateAreaInput) => repositories.inspections.updateArea(roomId, input),
    onSuccess: (room) => {
      mergeEntity(client, queryKeys.all, room);
      client.setQueryData(queryKeys.room(roomId), room);
      void client.invalidateQueries({ queryKey: queryKeys.rooms(inspectionId) });
    },
  });
}

export function useAddArea(inspectionId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: AddAreaInput) => repositories.inspections.addArea(inspectionId, input),
    onSuccess: (room) => {
      mergeEntity(client, queryKeys.all, room);
      client.setQueryData<Awaited<ReturnType<typeof repositories.inspections.rooms>>>(
        queryKeys.rooms(inspectionId),
        (current = []) =>
          current.some((item) => item.id === room.id) ? current : [...current, room],
      );
      void verifyQueries(client, [
        queryKeys.rooms(inspectionId),
        queryKeys.inspectionContext(inspectionId),
      ]);
    },
  });
}

export function useUpdateRoom(inspectionId: string, roomId: string) {
  const client = useQueryClient();
  const refresh = () =>
    verifyQueries(client, [
      queryKeys.room(roomId),
      queryKeys.rooms(inspectionId),
      queryKeys.inspectionContext(inspectionId),
    ]);
  return {
    note: useMutation({
      mutationFn: (note: string) => repositories.inspections.updateRoomNote(roomId, note),
      onMutate: async (note) => {
        await cancelQueries(client, [queryKeys.room(roomId), queryKeys.rooms(inspectionId)]);
        const previous = client.getQueryData(queryKeys.room(roomId));
        const operation = beginIntent(roomId, 'UPDATING', { note });
        patchEntity(
          client,
          queryKeys.all,
          roomId,
          { note },
          {
            state: 'UPDATING',
            operationId: operation,
          },
        );
        return { operation, previous };
      },
      onSuccess: (room, _note, context) => {
        if (!context || !completeIntent(roomId, context.operation, room)) return;
        mergeEntity(client, queryKeys.all, room, context.operation);
        client.setQueryData(queryKeys.room(roomId), room);
        void refresh();
      },
      onError: (_error, _note, context) => {
        if (!context) return;
        failIntent(roomId, context.operation);
        if (context.previous) client.setQueryData(queryKeys.room(roomId), context.previous);
        void refresh();
      },
    }),
    /**
     * Removes the room from the inspection entirely.
     *
     * No `mergeEntity` and no optimistic patch: the room is gone, so there is
     * no entity to merge into and the caller navigates away. `refresh` is what
     * drops it from the area list the technician returns to.
     */
    remove: useMutation({
      mutationFn: () => repositories.inspections.removeRoom(roomId),
      onSuccess: () => {
        client.removeQueries({ queryKey: queryKeys.room(roomId) });
        void refresh();
      },
    }),
    skip: useMutation({
      mutationFn: (reason?: string) => repositories.inspections.skipRoom(roomId, reason),
      onSuccess: (room) => {
        mergeEntity(client, queryKeys.all, room);
        client.setQueryData(queryKeys.room(roomId), room);
        void refresh();
      },
    }),
    /**
     * Submit Evidence, without waiting (the office, 2026-09-30: "when I click
     * the submit, it should not wait on the server, it should work on the
     * background").
     *
     * The area is drawn submitted on the tap and the screen goes back; the
     * photographs and the completion are sent behind it, saved first so a
     * closed app or a lost signal sends them later (`completeRoom`). Kept when
     * held. Only a refusal puts the area back -- rare, because the button opens
     * on the same rule the server runs -- and, the technician having left the
     * screen, an alert names the area and the reason.
     *
     * The callbacks live here rather than on the `mutate` call: react-query
     * drops a call's own callbacks once its screen unmounts, and this screen
     * unmounts on the tap.
     */
    complete: useMutation({
      mutationFn: () => repositories.inspections.completeRoom(roomId),
      onMutate: async () => {
        await cancelQueries(client, [queryKeys.room(roomId), queryKeys.rooms(inspectionId)]);
        const name = client.getQueryData<InspectionRoom>(queryKeys.room(roomId))?.name ?? 'This area';
        // Drawn as sending, not completed, while the area's own video is still
        // on this phone: the server completes it only once the video arrives,
        // and End job waits for that (2026-10-12).
        const patch = { completionStatus: roomRecordingStillUploading(roomId) ? 'RECORDING_SAVED' : 'COMPLETED' };
        const operation = beginIntent(roomId, 'UPDATING', patch);
        patchEntity(client, queryKeys.all, roomId, patch, { state: 'UPDATING', operationId: operation });
        return { operation, name };
      },
      onSuccess: (room, _variables, context) => {
        if (context && !completeIntent(roomId, context.operation, room)) return;
        mergeEntity(client, queryKeys.all, room, context?.operation);
        client.setQueryData(queryKeys.room(roomId), room);
        void refresh();
      },
      onError: (error, _variables, context) => {
        if (error instanceof QueuedOfflineError) {
          if (context) completeIntent(roomId, context.operation, undefined);
          void refresh();
          return;
        }
        if (context) failIntent(roomId, context.operation);
        void refresh();
        Alert.alert(
          `${context?.name ?? 'This area'} was not submitted`,
          error instanceof Error ? error.message : 'Open the area and submit it again.',
        );
      },
    }),
    /**
     * Change Evidence (the office, 2026-09-30): a submitted area back to work,
     * as if it were being done for the first time -- its notes and Submit
     * Evidence come back, and nothing opens the camera.
     *
     * Drawn reopened on the tap and sent behind it, saved first
     * (`reopenRoom`). Kept when held; put back, with an alert, only when the
     * server refuses -- a job already submitted, whose areas are the office's.
     */
    reopen: useMutation({
      mutationFn: () => repositories.inspections.reopenRoom(roomId),
      onMutate: async () => {
        await cancelQueries(client, [queryKeys.room(roomId), queryKeys.rooms(inspectionId)]);
        const patch = { completionStatus: 'NOT_STARTED' };
        const operation = beginIntent(roomId, 'UPDATING', patch);
        patchEntity(client, queryKeys.all, roomId, patch, { state: 'UPDATING', operationId: operation });
        return { operation };
      },
      onSuccess: (room, _variables, context) => {
        if (context && !completeIntent(roomId, context.operation, room)) return;
        mergeEntity(client, queryKeys.all, room, context?.operation);
        client.setQueryData(queryKeys.room(roomId), room);
        void refresh();
      },
      onError: (error, _variables, context) => {
        if (error instanceof QueuedOfflineError) {
          if (context) completeIntent(roomId, context.operation, undefined);
          void refresh();
          return;
        }
        if (context) failIntent(roomId, context.operation);
        void refresh();
        Alert.alert(
          'This area could not be reopened',
          error instanceof Error ? error.message : 'Try again in a moment.',
        );
      },
    }),
    confirmSummary: useMutation({
      mutationFn: () => repositories.inspections.confirmRoomSummary(roomId),
      onSuccess: (room) => {
        mergeEntity(client, queryKeys.all, room);
        client.setQueryData(queryKeys.room(roomId), room);
        void refresh();
      },
    }),
  };
}

/**
 * Marks every area a technician did not walk, in one action.
 *
 * An occupied visit is offered the standard fifteen-room layout, and a real
 * property is rarely all fifteen — there is no third bedroom, no laundry, no
 * carport. Disposing of those one at a time is the per-area toll the 2026-09-09
 * feedback asked us to remove, on the visit type with the least time to pay it.
 *
 * Sequential rather than parallel, and every failure is collected rather than
 * thrown. Firing ten writes at once on a weak signal is how they all time out,
 * and one refusal in the middle must not leave the technician unable to tell
 * which areas were dealt with — this returns the tally and the screen says so.
 *
 * A queued skip counts as done. `skipRoom` holds the write when the network is
 * gone and throws `QueuedOfflineError` to say so, which is the normal case for
 * this button: the technician is standing in the property, finishing up.
 */
export function useSkipAreas(inspectionId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (roomIds: readonly string[]) => {
      let skipped = 0;
      let queued = 0;
      const failed: string[] = [];
      for (const roomId of roomIds) {
        try {
          await repositories.inspections.skipRoom(roomId);
          skipped += 1;
        } catch (error) {
          if (error instanceof QueuedOfflineError) queued += 1;
          else failed.push(roomId);
        }
      }
      return { skipped, queued, failed };
    },
    onSettled: () =>
      verifyQueries(client, [
        queryKeys.roomRoot,
        queryKeys.rooms(inspectionId),
        queryKeys.inspectionContext(inspectionId),
        queryKeys.inspectionReport(inspectionId),
        queryKeys.dashboard,
      ]),
  });
}

export function useSaveRecording() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async ({ input }: { input: Parameters<typeof repositories.media.save>[0] }) => {
      const media = await repositories.media.save(input);
      const upload = await repositories.uploads.enqueue(media);
      return { media, upload };
    },
    onSuccess: ({ media, upload }) => {
      client.setQueryData<LocalMedia[]>(queryKeys.media(media.roomId), (current = []) =>
        current.some((item) => item.id === media.id) ? current : [media, ...current],
      );
      client.setQueryData<Awaited<ReturnType<typeof repositories.uploads.list>>>(
        queryKeys.uploads,
        (current = []) =>
          current.some((item) => item.id === upload.id) ? current : [upload, ...current],
      );
      void verifyQueries(client, [
        queryKeys.room(media.roomId),
        queryKeys.rooms(media.inspectionId),
        queryKeys.dashboard,
      ]);
    },
  });
}

export function useUploadActions() {
  const client = useQueryClient();
  const run = (action: (id: string) => Promise<void>) => async (id: string) => {
    await action(id);
    return repositories.uploads.list();
  };
  const refresh = (uploads: Awaited<ReturnType<typeof repositories.uploads.list>>) =>
    client.setQueryData(queryKeys.uploads, uploads);
  return {
    pause: useMutation({
      mutationFn: run(repositories.uploads.pause.bind(repositories.uploads)),
      onSuccess: refresh,
    }),
    resume: useMutation({
      mutationFn: run(repositories.uploads.resume.bind(repositories.uploads)),
      onSuccess: refresh,
    }),
    retry: useMutation({
      mutationFn: run(repositories.uploads.retry.bind(repositories.uploads)),
      onSuccess: refresh,
    }),
    retryProcessing: useMutation({
      mutationFn: run(repositories.uploads.retryProcessing.bind(repositories.uploads)),
      onSuccess: refresh,
    }),
    remove: useMutation({
      mutationFn: run(repositories.uploads.remove.bind(repositories.uploads)),
      onSuccess: refresh,
    }),
  };
}

export function useFindingActions(inspectionId: string, findingId: string) {
  const client = useQueryClient();
  const refresh = () =>
    verifyQueries(client, [queryKeys.finding(findingId), queryKeys.findings(inspectionId)]);
  const authoritative = (finding: Awaited<ReturnType<typeof repositories.findings.approve>>) => {
    mergeEntity(client, queryKeys.all, finding);
    void refresh();
  };
  return {
    approve: useMutation({
      mutationFn: () => repositories.findings.approve(findingId),
      onSuccess: authoritative,
    }),
    edit: useMutation({
      mutationFn: ({ observation, notes }: { observation: string; notes: string }) =>
        repositories.findings.edit(findingId, observation, notes),
      onSuccess: authoritative,
    }),
    reject: useMutation({
      mutationFn: (reason: string) => repositories.findings.reject(findingId, reason),
      onSuccess: authoritative,
    }),
    reinspect: useMutation({
      mutationFn: (reason: string) => repositories.findings.requestReinspection(findingId, reason),
      onSuccess: authoritative,
    }),
  };
}

export function matchesInspectionFilter(status: InspectionStatus, filter: string) {
  return filter === 'ALL' || status === filter;
}
export function matchesFindingFilter(status: FindingStatus, filter: string) {
  return filter === 'ALL' || status === filter;
}

/** The technician's own home address, kept on their profile; their route starts at the office (2026-10-22). */
export function useTechnicianHome() {
  return useQuery({
    queryKey: queryKeys.technicianHome,
    queryFn: () => repositories.home.get(),
  });
}

/**
 * Saves a home and caches what the server geocoded it to.
 *
 * The cache is written from the response rather than invalidated, so the
 * matched address the server read back appears the instant it is saved --
 * which is the moment a wrong suburb is worth catching.
 */
export function useSetTechnicianHome() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (address: string) => repositories.home.set(address),
    onSuccess: (home) => client.setQueryData(queryKeys.technicianHome, home),
  });
}

export function useClearTechnicianHome() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: () => repositories.home.clear(),
    onSuccess: () => client.setQueryData(queryKeys.technicianHome, null),
  });
}

/**
 * A job's materials (2026-11-19, phase 7): one read when the job or its
 * Materials screen opens, kept like the job's other data. Not refetched on a
 * timer: the truck changes when somebody records something.
 */
export function useJobStock(inspectionId: string) {
  return useQuery({
    queryKey: queryKeys.jobStock(inspectionId),
    queryFn: () => repositories.stock.forJob(inspectionId),
    enabled: Boolean(inspectionId),
  });
}

/**
 * What this phone holds for the job and the server does not: slips recorded
 * and not yet sent, and slips the server refused after the phone had kept
 * them. Read from the phone's own storage, so always asked afresh.
 */
export function useJobStockLocal(inspectionId: string) {
  return useQuery({
    queryKey: queryKeys.jobStockLocal(inspectionId),
    queryFn: async () => ({ pending: await repositories.stock.pending(inspectionId), refused: await repositories.stock.refused(inspectionId) }),
    enabled: Boolean(inspectionId),
    staleTime: 0,
    gcTime: 0,
  });
}

/**
 * A job's held writes the server refused, or the phone gave up on, after it
 * had kept them (2026-12-02): see `write-refusals`. Read from the phone alone,
 * and read again the moment the queue notes one -- the drain runs with nobody
 * watching, often while this job is on screen -- so nothing polls.
 */
export function useRefusedWrites(inspectionId: string) {
  const client = useQueryClient();
  useEffect(
    () => subscribeToWriteRefusals(() => void client.invalidateQueries({ queryKey: queryKeys.refusedWritesRoot })),
    [client],
  );
  return useQuery({
    queryKey: queryKeys.refusedWrites(inspectionId),
    queryFn: async () => (await readWriteRefusals()).filter((row) => row.inspectionId === inspectionId),
    enabled: Boolean(inspectionId),
    staleTime: 0,
    gcTime: 0,
  });
}

/** "OK, I have read this": a job's refusals are put away together. */
export function useDismissRefusedWrites(inspectionId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (ids: string[]) => dismissWriteRefusals(ids),
    onSettled: () => void client.invalidateQueries({ queryKey: queryKeys.refusedWrites(inspectionId) }),
  });
}

export function useJobStockActions(inspectionId: string) {
  const client = useQueryClient();
  const readLocal = () => client.invalidateQueries({ queryKey: queryKeys.jobStockLocal(inspectionId) });
  return {
    /**
     * Saved on the phone before it is sent. A reply replaces what the screen
     * shows; a slip held for want of signal throws `QueuedOfflineError`, which
     * the screen treats as kept, and the phone's own list is read again either
     * way so it shows as waiting.
     */
    record: useMutation({
      mutationFn: (slip: PendingSlip) => repositories.stock.record(slip),
      onSuccess: (stock) => {
        client.setQueryData(queryKeys.jobStock(inspectionId), stock);
        // My truck and Home's truck card show the same truck (2026-12-14): read again, not left as they were.
        void client.invalidateQueries({ queryKey: queryKeys.myTrucks });
      },
      // Refused -- not enough in the truck, say: the truck is read again, so the numbers and the + and − limits are the office's.
      onError: (error) => {
        if (!(error instanceof QueuedOfflineError)) void client.invalidateQueries({ queryKey: queryKeys.jobStock(inspectionId) });
      },
      onSettled: () => void readLocal(),
    }),
    dismiss: useMutation({
      mutationFn: (clientRequestId: string) => repositories.stock.dismissRefusal(clientRequestId),
      onSettled: () => void readLocal(),
    }),
  };
}

/**
 * The Schedule's tasks for one Texas day (2026-12-08): what the office made on
 * the Schedule for this technician, beside the day's jobs.
 *
 * One read of this app's own API when the day is shown, and the same
 * minute-level safety net the job lists have while the app is on screen -- a
 * task the office adds at ten is on the phone by a minute past, with nobody
 * pulling to refresh. Nothing here reaches Jobber or a billed provider.
 */
export function useTechnicianTasks(day: string, { enabled = true }: { enabled?: boolean } = {}) {
  return useQuery({
    queryKey: queryKeys.tasks(day),
    queryFn: () => repositories.tasks.forDay(day),
    enabled: enabled && Boolean(day),
    refetchInterval: assignmentRefreshInterval,
    refetchIntervalInBackground: false,
  });
}

/** One task. What the day's list already holds is shown while it is asked for, so the screen opens at once. */
export function useTechnicianTask(taskId: string) {
  const client = useQueryClient();
  return useQuery({
    queryKey: queryKeys.task(taskId),
    queryFn: () => repositories.tasks.one(taskId),
    enabled: Boolean(taskId),
    placeholderData: () => {
      for (const [, list] of client.getQueriesData<TechnicianTasks>({ queryKey: queryKeys.tasksRoot })) {
        const found = list?.tasks.find((task) => task.id === taskId);
        if (found) return found;
      }
      return undefined;
    },
  });
}

/** The Start this phone holds for a task and the server has not had. Read from the phone's own storage, so always asked afresh. */
export function useTaskHeldStart(taskId: string) {
  return useQuery({
    queryKey: queryKeys.taskHeldStart(taskId),
    queryFn: () => repositories.tasks.heldStart(taskId),
    enabled: Boolean(taskId),
    staleTime: 0,
    gcTime: 0,
  });
}

export function useTaskActions(taskId: string) {
  const client = useQueryClient();
  /** The server's answer is the task as it now is: shown at once, and the day's lists are read again. */
  const took = (task: TechnicianTask | null) => {
    if (!task) return;
    client.setQueryData(queryKeys.task(taskId), task);
    void client.invalidateQueries({ queryKey: queryKeys.tasksRoot });
  };
  const readHeld = () => client.invalidateQueries({ queryKey: queryKeys.taskHeldStart(taskId) });
  return {
    /**
     * Kept on the phone before it is sent. With no signal it throws
     * `ApiConnectionError`, which the screen treats as kept: the phone's own
     * copy is read again either way, and the clock runs from it.
     */
    start: useMutation({
      mutationFn: (at: string) => repositories.tasks.start(taskId, at),
      onSuccess: took,
      onSettled: () => void readHeld(),
    }),
    sendHeld: useMutation({
      mutationFn: () => repositories.tasks.sendHeldStart(taskId),
      onSuccess: took,
      onSettled: () => void readHeld(),
    }),
    addPhoto: useMutation({
      mutationFn: (photo: TaskPhotoToSend) => repositories.tasks.addPhoto(taskId, photo),
      onSuccess: took,
      onSettled: () => void readHeld(),
    }),
    complete: useMutation({
      mutationFn: (at: string) => repositories.tasks.complete(taskId, at),
      onSuccess: took,
      onSettled: () => void readHeld(),
    }),
  };
}

/**
 * The truck counts the office has opened for this technician (2026-11-19).
 * Asked when the home screen or the count opens, and kept: not on a timer,
 * since a count changes when the office starts one or this phone counts.
 */
export function useTruckCounts() {
  return useQuery({ queryKey: queryKeys.truckCounts, queryFn: () => repositories.counts.mine() });
}

/** What this phone has counted for a count and the server has not confirmed. Read from the phone's own storage, so always asked afresh. */
export function useTruckCountLocal(countId: string) {
  return useQuery({ queryKey: queryKeys.truckCountLocal(countId), queryFn: () => repositories.counts.pending(countId), enabled: Boolean(countId), staleTime: 0, gcTime: 0 });
}

/** Counts the server refused after this phone had kept them. */
export function useTruckCountRefusals() {
  return useQuery({ queryKey: queryKeys.truckCountRefusals, queryFn: () => repositories.counts.refused(), staleTime: 0, gcTime: 0 });
}

export function useTruckCountActions() {
  const client = useQueryClient();
  const readLocal = () => client.invalidateQueries({ queryKey: ['truckCountLocal'] });
  return {
    /**
     * Saved on the phone before it is sent. A reply replaces the list; a save
     * held for want of signal throws `QueuedOfflineError`, which the screen
     * treats as kept, and the phone's own copy is read again either way.
     */
    save: useMutation({
      mutationFn: (count: PendingCount) => repositories.counts.save(count),
      onSuccess: (saved) => client.setQueryData(queryKeys.truckCounts, { counts: saved.counts }),
      onSettled: () => void readLocal(),
    }),
    dismiss: useMutation({
      mutationFn: (countId: string) => repositories.counts.dismissRefusal(countId),
      onSettled: () => void readLocal(),
    }),
  };
}

/**
 * My truck (2026-11-24): what is on the technician's trucks, what has run low,
 * their asks and latest slips. Asked when Home or My truck opens, and kept: not
 * on a timer, since a truck changes when somebody records something.
 */
export function useMyTrucks() {
  return useQuery({ queryKey: queryKeys.myTrucks, queryFn: () => repositories.stock.myTrucks() });
}

/** What this phone holds that the server does not: asks and slips not yet sent, and asks and slips the server refused after the phone had kept them. */
export function useMyTruckLocal() {
  return useQuery({
    queryKey: queryKeys.myTruckLocal,
    queryFn: async () => ({
      pending: await repositories.stock.pendingAsks(),
      refused: await repositories.stock.refusedAsks(),
      refusedSlips: await repositories.stock.refusedSlips(),
      pendingSlips: await repositories.stock.pendingSlips(),
    }),
    staleTime: 0,
    gcTime: 0,
  });
}

/**
 * Mounted once, with the queue's drain (2026-12-14): a slip or an ask the
 * drain sent or let go of -- signal back, nobody watching -- reads the truck,
 * every job's materials and the phone's own lists again, so what is on screen
 * moves without a pull. Only queries on screen are fetched; nothing billed.
 */
export function useStockQueueRefresh() {
  const client = useQueryClient();
  useEffect(
    () =>
      subscribeToStockQueue(() => {
        for (const queryKey of [['jobStock'], ['jobStockLocal'], queryKeys.myTrucks, queryKeys.myTruckLocal]) void client.invalidateQueries({ queryKey });
      }),
    [client],
  );
}

export function useTruckAskActions() {
  const client = useQueryClient();
  const readLocal = () => client.invalidateQueries({ queryKey: queryKeys.myTruckLocal });
  return {
    /** Saved on the phone before it is sent; held for want of signal it throws `QueuedOfflineError`, which the screen treats as kept. */
    ask: useMutation({
      mutationFn: (ask: PendingAsk) => repositories.stock.ask(ask),
      onSuccess: (trucks) => client.setQueryData(queryKeys.myTrucks, trucks),
      onSettled: () => void readLocal(),
    }),
    dismiss: useMutation({
      mutationFn: (clientRequestId: string) => repositories.stock.dismissAskRefusal(clientRequestId),
      onSettled: () => void readLocal(),
    }),
  };
}
