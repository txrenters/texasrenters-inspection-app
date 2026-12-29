'use client';

import type { VideoPlayback } from './playback';
import type {
  AdminWorkOrder,
  RecordingDownload,
  RecordingTranscript,
  AccountDeletionPreflight,
  AccountDeletionResult,
  AdminAssignment,
  AdminAssignmentListItem,
  PropertyPosition,
  TechnicianAssignments,
  TechnicianDayTimeline,
  TechnicianRoute,
  TechnicianPhone,
  TechnicianPosition,
  TechnicianTrail,
  AdminAuditEvent,
  AdminBulkDeleteResult,
  AdminCharge,
  AdminChargeReport,
  AdminChargeRule,
  AdminDashboard,
  AdminDashboardOutlook,
  AdminDeleteResult,
  AdminEvidenceRequest,
  AdminFloorPlan,
  AdminFloorPlanExtractionJob,
  AdminFloorPlanExtractionStarted,
  AdminInspection,
  OfficeNote,
  OfficeNoteInput,
  AdminInspectionArea,
  AdminInspectionComparison,
  AdminInspectionFinding,
  AdminInspectionMedia,
  AdminInspectionPets,
  AdminInspectionPhoto,
  AdminLease,
  AdminPortfolio,
  AdminProperty,
  InspectionOnFile,
  PropertyPrivateDetails,
  AdminPropertyArea,
  AdminReportShare,
  ReportShareKind,
  AdminRole,
  AdminRoleSummary,
  AdminTechnician,
  AdminUnit,
  DeletedDemoProperty,
  ComparisonReport,
  AdminUser,
  AdminUserDetail,
  UpdateAccountProfileInput,
  AiAnalysisPreview,
  AiEvaluationRun,
  AiEvaluationRunSummary,
  AiGuidanceHistory,
  AiGuidanceSample,
  AiGuidanceSaveResult,
  AiProviderName,
  ApiClientRevocation,
  ApiClientSummary,
  ApiDocument,
  IssuedApiKey,
  AiScorecard,
  FindingEditInput,
  FindingRejectReason,
  AiSettings,
  AreaChecklistEntry,
  AreaChecklistPrefillResult,
  AreaRecordingSummaryView,
  RecordingActionRepairInput,
  InspectionRecordingSummaries,
  InspectionRecordingSummaryResult,
  InspectionChecklistPrefillResult,
  AreaEvidenceBundle,
  AreaEvidenceSummary,
  AreaReviewMark,
  CreatedTechnicianAccount,
  CreatedUserAccount,
  MailDeliveryResult,
  MergeInspectionAreasResult,
  PermissionGroup,
  PropertywareSyncError,
  PropertywareSyncRun,
  ProviderReadiness,
  JobberBookingContext,
  AdminJob,
  AddJobWorkInput,
  CreateJobInput,
  JobNextNumber,
  JobberConnection,
  JobberDayComparison,
  JobberUnscheduled,
  WorkOrderSuggestionAssigned,
  JobberVisitDetails,
  JobberAssignee,
  JobberMismatchCheck,
  JobberPropertyLink,
  JobberSyncResult,
  JobberVisitImport,
  LiveFix,
} from '@texasrenters/shared';
import { allPropertywareEntities } from '@texasrenters/shared';
import {
  keepPreviousData,
  queryOptions,
  useInfiniteQuery,
  useMutation,
  useQueries,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';

import { useCallback, useEffect, useRef } from 'react';

import { api, apiUpload, type Page, queryString } from './api';
import { planningKeys } from './planning-queries';
import {
  beginEntityOperation,
  cancelAffectedQueries,
  clearEntityOperation,
  completeEntityDeletion,
  completeEntityOperation,
  createOperationId,
  failEntityOperation,
  insertEntityIntoList,
  mergeAuthoritativeEntity,
  patchEntityById,
  patchEntityInQueries,
  removeEntityFromQueries,
  replaceTemporaryEntity,
  snapshotEntity,
  verifyAffectedQueries,
} from './state-consistency';

export const keys = {
  all: ['admin'] as const,
  dashboard: ['admin', 'dashboard'] as const,
  jobberDay: (date: string) => ['admin', 'jobber', 'day', date] as const,
  jobberUnscheduled: ['admin', 'jobber', 'unscheduled'] as const,
  jobberVisitDetails: (jobberVisitId: string) => ['admin', 'jobber', 'visit-details', jobberVisitId] as const,
  tenants: (query: Record<string, string | number | boolean | undefined>) =>
    ['admin', 'tenants', query] as const,
  clientErrors: (query: Record<string, string | number | boolean | undefined>) =>
    ['admin', 'client-errors', query] as const,
  clientErrorSummary: ['admin', 'client-errors', 'summary'] as const,
  portfoliosRoot: ['admin', 'portfolios'] as const,
  portfolios: (search: string) => ['admin', 'portfolios', search] as const,
  propertiesRoot: ['admin', 'properties'] as const,
  propertyOptions: (portfolioId: string, search: string) =>
    ['admin', 'property-options', portfolioId, search] as const,
  properties: (query: object) => ['admin', 'properties', query] as const,
  property: (id: string) => ['admin', 'property', id] as const,
  floorPlans: (id: string) => ['admin', 'property', id, 'floor-plans'] as const,
  inspectionImport: (jobId: string) => ['admin', 'inspection-import', jobId] as const,
  activeInspectionImport: (inspectionId: string) =>
    ['admin', 'inspection-import', 'active', inspectionId] as const,
  runningImports: ['admin', 'inspection-import', 'running'] as const,
  propertyAreas: (id: string) => ['admin', 'property', id, 'areas'] as const,
  units: (id: string) => ['admin', 'units', id] as const,
  leases: (id: string) => ['admin', 'leases', id] as const,
  jobberBookingContext: (query: object) => ['admin', 'jobber-booking-context', query] as const,
  jobNextNumber: ['admin', 'jobs', 'next-number'] as const,
  job: (id: string) => ['admin', 'jobs', id] as const,
  inspectionsRoot: ['admin', 'inspections'] as const,
  inspections: (query: object) => ['admin', 'inspections', query] as const,
  inspection: (id: string) => ['admin', 'inspection', id] as const,
  inspectionAudit: (id: string, page: number) =>
    ['admin', 'inspection', id, 'audit', page] as const,
  inspectionMedia: (id: string) => ['admin', 'inspection', id, 'media'] as const,
  inspectionWorkOrder: (id: string) => ['admin', 'inspection', id, 'work-order'] as const,
  inspectionPhotos: (id: string) => ['admin', 'inspection', id, 'photos'] as const,
  /**
   * Area-first evidence. One summary per inspection, one bundle per area, so an
   * opened area caches independently and switching back is instant.
   */
  areaEvidenceSummary: (id: string) => ['admin', 'inspection', id, 'area-evidence'] as const,
  areaEvidence: (id: string, areaId: string) =>
    ['admin', 'inspection', id, 'area-evidence', areaId] as const,
  /**
   * Every area's summary, under the area-evidence prefix so that whatever
   * refreshes the areas -- "Summarize every room" among them -- refreshes this.
   */
  recordingSummaries: (id: string) =>
    ['admin', 'inspection', id, 'area-evidence', 'recording-summaries'] as const,
  inspectionAreas: (id: string) => ['admin', 'inspection', id, 'areas'] as const,
  evidenceRequests: (id: string) => ['admin', 'inspection', id, 'evidence-requests'] as const,
  inspectionComparison: (id: string) => ['admin', 'inspection', id, 'comparison'] as const,
  comparisonReport: (id: string) => ['admin', 'inspection', id, 'comparison-report'] as const,
  inspectionPets: (id: string) => ['admin', 'inspection', id, 'pets'] as const,
  inspectionCharges: (id: string) => ['admin', 'inspection', id, 'charges'] as const,
  chargeReport: (id: string) => ['admin', 'inspection', id, 'charge-report'] as const,
  chargeRules: ['admin', 'charge-rules'] as const,
  /** One document's links, or -- without `kind` -- the prefix covering both. */
  reportShares: (id: string, kind?: ReportShareKind) =>
    kind
      ? (['admin', 'inspection', id, 'report-shares', kind] as const)
      : (['admin', 'inspection', id, 'report-shares'] as const),
  inspectionFindings: (id: string, page: number, reviewStatus: string, kind = 'ALL') =>
    ['admin', 'inspection', id, 'findings', page, reviewStatus, kind] as const,
  technicianLocations: ['technician-locations'] as const,
  technicianLiveFixes: ['technician-live-fixes'] as const,
  technicianPhones: ['technician-phones'] as const,
  propertyLocations: ['property-locations'] as const,
  technicianRoute: (id: string, date: string) => ['technician-route', id, date] as const,
  technicianTimeline: (id: string, date: string) =>
    ['technician-timeline', id, date] as const,
  technicianTrail: (id: string, date: string) => ['technician-trail', id, date] as const,
  /** Under the followed route's key, so refreshing one technician's route refreshes both. */
  technicianContextRoute: (id: string, date: string) =>
    ['technician-route', id, date, 'context'] as const,
  mapAssignments: (date: string) => ['map-assignments', date] as const,
  assignmentsRoot: ['admin', 'assignments'] as const,
  assignments: (query: object) => ['admin', 'assignments', query] as const,
  techniciansRoot: ['admin', 'technicians'] as const,
  technicians: (query: object) => ['admin', 'technicians', query] as const,
  technician: (id: string) => ['admin', 'technician', id] as const,
  usersRoot: ['admin', 'access', 'users'] as const,
  videoPlayback: (mediaId: string) => ['admin', 'video-playback', mediaId] as const,
  recordingTranscript: (mediaId: string) => ['admin', 'recording-transcript', mediaId] as const,
  accountDeletionPreflight: (scope: string, id: string) =>
    ['admin', 'account-deletion-preflight', scope, id] as const,
  users: (query: object) => ['admin', 'access', 'users', query] as const,
  user: (id: string) => ['admin', 'access', 'user', id] as const,
  rolesRoot: ['admin', 'access', 'roles'] as const,
  roles: (query: object) => ['admin', 'access', 'roles', query] as const,
  role: (id: string) => ['admin', 'access', 'role', id] as const,
  permissionCatalog: ['admin', 'access', 'permissions'] as const,
  propertyware: ['admin', 'propertyware'] as const,
  propertywareSchedule: ['admin', 'propertyware', 'schedule'] as const,
  syncRuns: ['admin', 'propertyware', 'runs'] as const,
  syncErrors: (runId: string, page: number) =>
    ['admin', 'propertyware', 'runs', runId, 'errors', page] as const,
  providers: ['admin', 'providers'] as const,
  jobber: ['admin', 'jobber'] as const,
  jobberQueue: ['admin', 'jobber', 'queue'] as const,
  jobberVisitImports: ['admin', 'jobber', 'visit-imports'] as const,
  jobberAssignees: ['admin', 'jobber', 'assignee-queue'] as const,
  jobberMismatches: ['admin', 'jobber', 'mismatches'] as const,
  aiSettings: ['admin', 'ai-settings'] as const,
  aiGuidance: ['admin', 'ai-guidance'] as const,
  aiGuidanceSamples: ['admin', 'ai-guidance', 'samples'] as const,
  aiScorecard: (days: number) => ['admin', 'ai-scorecard', days] as const,
  aiEvaluations: ['admin', 'ai-evaluations'] as const,
  aiEvaluation: (id: string) => ['admin', 'ai-evaluations', id] as const,
  openApiDocument: ['admin', 'system', 'openapi'] as const,
  apiClientsRoot: ['admin', 'api-clients'] as const,
  apiClients: (query: object) => ['admin', 'api-clients', query] as const,
};

export const useDashboard = () =>
  useQuery({
    queryKey: keys.dashboard,
    queryFn: ({ signal }) => api<AdminDashboard>('/api/v1/admin/dashboard', { signal }),
  });
/**
 * The schedule ahead and each quarter's plan, for the dashboard's charts.
 *
 * Keyed under the dashboard's own key, so whatever refreshes the dashboard's
 * figures (a visit booked, assigned or sent in) refreshes these with them.
 */
export const useDashboardOutlook = (enabled = true) =>
  useQuery({
    enabled,
    queryKey: [...keys.dashboard, 'outlook'] as const,
    queryFn: ({ signal }) => api<AdminDashboardOutlook>('/api/v1/admin/dashboard/outlook', { signal }),
  });
export const usePortfolios = (search = '') =>
  useInfiniteQuery({
    queryKey: keys.portfolios(search),
    initialPageParam: 1,
    queryFn: ({ pageParam, signal }) =>
      api<Page<AdminPortfolio>>(
        `/api/v1/admin/portfolios${queryString({ page: pageParam, pageSize: 10, search })}`,
        { signal },
      ),
    getNextPageParam: (lastPage) =>
      lastPage.page < lastPage.totalPages ? lastPage.page + 1 : undefined,
  });
export const useProperties = (
  query: Record<string, string | number | boolean | undefined>,
  enabled = true,
) =>
  useQuery({
    queryKey: keys.properties(query),
    queryFn: ({ signal }) =>
      api<Page<AdminProperty>>(`/api/v1/admin/properties${queryString(query)}`, { signal }),
    enabled,
    placeholderData: keepPreviousData,
  });
/**
 * Property options, optionally narrowed to one portfolio.
 *
 * `portfolioId` is deliberately optional: an empty value is dropped by
 * `queryString`, so the request returns every active property. Scheduling
 * starts from the address a coordinator was given, and requiring them to first
 * recall which portfolio owns it inverted the order they actually work in.
 */
export const usePropertyOptions = (portfolioId: string, search = '') =>
  useInfiniteQuery({
    queryKey: keys.propertyOptions(portfolioId, search),
    initialPageParam: 1,
    queryFn: ({ pageParam, signal }) =>
      api<Page<AdminProperty>>(
        `/api/v1/admin/properties${queryString({
          page: pageParam,
          pageSize: 10,
          portfolioId,
          active: true,
          search,
        })}`,
        { signal },
      ),
    getNextPageParam: (lastPage) =>
      lastPage.page < lastPage.totalPages ? lastPage.page + 1 : undefined,
  });
export const useProperty = (id: string) =>
  useQuery({
    queryKey: keys.property(id),
    queryFn: ({ signal }) => api<AdminProperty>(`/api/v1/admin/properties/${id}`, { signal }),
    enabled: Boolean(id),
  });
/**
 * A property's access codes and owner phones, only once somebody asks to see
 * them. Not kept after the card closes (`gcTime: 0`): codes that open a home
 * should not sit in the page's memory waiting to be read.
 */
export const usePropertyPrivateDetails = (id: string, enabled: boolean) =>
  useQuery({
    queryKey: [...keys.property(id), 'private'],
    queryFn: ({ signal }) =>
      api<PropertyPrivateDetails>(`/api/v1/admin/properties/${id}/private-details`, { signal }),
    enabled: Boolean(id) && enabled,
    gcTime: 0,
    staleTime: 0,
  });
export const useUnits = (id: string) =>
  useQuery({
    queryKey: keys.units(id),
    queryFn: ({ signal }) =>
      api<Page<AdminUnit>>(`/api/v1/admin/properties/${id}/units?page=1&pageSize=100`, { signal }),
    enabled: Boolean(id),
  });
export const useFloorPlans = (id: string) =>
  useQuery({
    queryKey: keys.floorPlans(id),
    queryFn: ({ signal }) =>
      api<AdminFloorPlan[]>(`/api/v1/admin/properties/${id}/floor-plans`, { signal }),
    enabled: Boolean(id),
  });
export const usePropertyAreas = (id: string) =>
  useQuery({
    queryKey: keys.propertyAreas(id),
    queryFn: ({ signal }) =>
      api<AdminPropertyArea[]>(`/api/v1/admin/properties/${id}/areas`, { signal }),
    enabled: Boolean(id),
  });
export const useLeases = (id: string) =>
  useQuery({
    queryKey: keys.leases(id),
    queryFn: ({ signal }) =>
      api<Page<AdminLease>>(`/api/v1/admin/units/${id}/leases?page=1&pageSize=100`, { signal }),
    enabled: Boolean(id),
  });
/**
 * Whether a new inspection's visit can be booked in Jobber, and what the form starts from.
 *
 * Keeps the previous answer while a new one loads: the technician changing
 * refetches this, and the form should not blink away under the coordinator.
 */
export const useJobberBookingContext = (
  query: { propertyId: string; unitId?: string; leaseId?: string; technicianId?: string },
  enabled: boolean,
) =>
  useQuery({
    queryKey: keys.jobberBookingContext(query),
    queryFn: ({ signal }) =>
      api<JobberBookingContext>(`/api/v1/admin/inspections/jobber-booking-context${queryString(query)}`, {
        signal,
      }),
    enabled: enabled && Boolean(query.propertyId),
    placeholderData: keepPreviousData,
  });
/**
 * The number a new job would be given, shown in the New job panel as it opens.
 * Not held: a job saved meanwhile takes it, and the server gives the next one.
 * Asked again each time the panel opens, never polled.
 */
export const useNextJobNumber = (enabled: boolean) =>
  useQuery({
    queryKey: keys.jobNextNumber,
    queryFn: ({ signal }) => api<JobNextNumber>('/api/v1/admin/jobs/next-number', { signal }),
    enabled,
    staleTime: 0,
    gcTime: 0,
  });
/**
 * Makes a job and every inspection ticked in it (POST /admin/jobs). Every list
 * a new inspection can appear in is read again: the inspections, the
 * assignments, the dashboard and the Schedule's days.
 */
export function useCreateJob() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateJobInput) =>
      api<AdminJob>('/api/v1/admin/jobs', { method: 'POST', body: JSON.stringify(input) }),
    onSuccess: (job) => {
      client.setQueryData(keys.job(job.id), job);
      void verifyAffectedQueries(client, [
        keys.inspectionsRoot,
        keys.assignmentsRoot,
        keys.dashboard,
        ['admin', 'jobber', 'day'],
      ]);
    },
  });
}
/**
 * Assign on a suggestion's card in the Schedule's Unscheduled panel
 * (2026-12-10): the work order gets the technician and the day suggested, in
 * this app only. The server reads who and which day; only the work order is
 * named here. Every list the assignment shows in is read again.
 */
export function useAssignSuggestedWorkOrder() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (inspectionId: string) =>
      api<WorkOrderSuggestionAssigned>(`/api/v1/admin/work-order-matching/suggestions/${inspectionId}/assign`, { method: 'POST' }),
    onSuccess: () => {
      void verifyAffectedQueries(client, [
        keys.inspectionsRoot,
        keys.assignmentsRoot,
        keys.dashboard,
        ['admin', 'jobber', 'day'],
        ['admin', 'work-order-matching', 'suggestions'],
      ]);
    },
  });
}
/**
 * A work order's card that only this app has, dragged on the Schedule
 * (2026-12-18: "is there a way we can make them drag?"): onto another
 * technician it is reassigned, onto another day it is moved. The two requests
 * the work order's own page makes -- no new endpoint -- and each queues the
 * change for its Jobber job. One request a drop.
 */
export function useWorkOrderCardDrop() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async ({
      inspectionId,
      technicianId,
      date,
      unassigned,
    }: {
      inspectionId: string;
      technicianId?: string;
      date?: string;
      /** Nobody is on it: it is assigned, where one somebody is on is reassigned. */
      unassigned?: boolean;
    }) => {
      if (technicianId)
        await api(`/api/v1/admin/inspections/${inspectionId}/${unassigned ? 'assign' : 'reassign'}`, {
          method: 'POST',
          body: JSON.stringify({ technicianId, reason: 'Dragged on the Schedule', idempotencyKey: crypto.randomUUID() }),
        });
      else if (date)
        await api(`/api/v1/admin/inspections/${inspectionId}`, { method: 'PATCH', body: JSON.stringify({ scheduledAt: date }) });
      return { inspectionId };
    },
    onSuccess: () => {
      void verifyAffectedQueries(client, [keys.inspectionsRoot, keys.assignmentsRoot, keys.dashboard, ['admin', 'jobber', 'day']]);
    },
  });
}
/**
 * "Send to Jobber" on a work order that has a technician and a day here and no
 * visit in Jobber (2026-12-18). One request, which queues the send; the day is
 * read again so the card says it is on its way.
 */
export function useSendWorkOrderToJobber() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (inspectionId: string) =>
      api<{ inspectionId: string; queued: true }>(`/api/v1/admin/work-order-matching/waiting/${inspectionId}/send-to-jobber`, { method: 'POST' }),
    onSuccess: () => {
      void verifyAffectedQueries(client, [['admin', 'jobber', 'day']]);
    },
  });
}
/** What a work order's notes or messages saying it is done changes: the lists, the counts and the suggestions. */
const DONE_READING_AFFECTS = [
  keys.inspectionsRoot,
  keys.dashboard,
  ['admin', 'work-order-matching', 'suggestions'],
] as const;

/**
 * "Read notes of waiting work orders" (2026-12-10): whether each waiting work
 * order's notes or messages say the work was done. At most 100 a press, each
 * a short AI reading on the server, under its daily ceiling; one already read
 * with the same text costs nothing.
 */
export function useReadWaitingWorkOrderNotes() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: () =>
      api<{ checked: number; done: number }>('/api/v1/admin/work-order-matching/done-readings/read-waiting', { method: 'POST' }),
    onSuccess: () => void verifyAffectedQueries(client, [...DONE_READING_AFFECTS]),
  });
}

/** "Not done": the work order waits again, whatever its notes said. Recorded in the audit log. */
export function useDismissWorkOrderDoneReading() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (inspectionId: string) =>
      api<{ inspectionId: string; waiting: true }>(
        `/api/v1/admin/work-order-matching/done-readings/${inspectionId}/dismiss`,
        { method: 'POST' },
      ),
    onSuccess: () => void verifyAffectedQueries(client, [...DONE_READING_AFFECTS]),
  });
}

/** One job, for its page (2026-11-20): its inspections, their states, the lead's services. */
export const useJob = (id: string) =>
  useQuery({
    queryKey: keys.job(id),
    queryFn: ({ signal }) => api<AdminJob>(`/api/v1/admin/jobs/${id}`, { signal }),
    enabled: Boolean(id),
  });
/**
 * Add work to a job, and take work nobody started off it. Each answers with
 * the job as it now is, and every list the inspections appear in is read again.
 */
export function useJobWork(jobId: string) {
  const client = useQueryClient();
  const settle = (job: AdminJob) => {
    client.setQueryData(keys.job(job.id), job);
    void verifyAffectedQueries(client, [
      keys.inspectionsRoot,
      keys.assignmentsRoot,
      keys.dashboard,
      ['admin', 'jobber', 'day'],
    ]);
  };
  return {
    add: useMutation({
      mutationFn: (input: AddJobWorkInput) =>
        api<AdminJob>(`/api/v1/admin/jobs/${jobId}/work`, { method: 'POST', body: JSON.stringify(input) }),
      onSuccess: settle,
    }),
    takeOff: useMutation({
      mutationFn: (inspectionId: string) =>
        api<AdminJob>(`/api/v1/admin/jobs/${jobId}/work/${inspectionId}/take-off`, { method: 'POST' }),
      onSuccess: settle,
    }),
  };
}
export const useInspections = (
  query: Record<string, string | number | boolean | undefined>,
  /** Off for an account that may not read inspections, so nothing is asked that will be refused. */
  enabled = true,
) =>
  useQuery({
    queryKey: keys.inspections(query),
    queryFn: ({ signal }) =>
      // `typeCounts` only when the query asks `withTypeCounts`: how many of each
      // type the same filters hold, for the list's type tabs.
      api<Page<AdminInspection> & { typeCounts?: Partial<Record<string, number>> }>(
        `/api/v1/admin/inspections${queryString(query)}`,
        { signal },
      ),
    placeholderData: keepPreviousData,
    enabled,
  });
/**
 * The choices of the Work orders list's Maintenance status filter: what its
 * work orders are at now, in the maintenance app's words, with how many. One
 * read of this app's own database as the page opens, kept five minutes.
 */
export const useWorkOrderMaintenanceStatuses = () =>
  useQuery({
    queryKey: ['admin', 'work-orders', 'maintenance-statuses'],
    queryFn: ({ signal }) => api<Array<{ status: string; count: number }>>('/api/v1/admin/work-orders/maintenance-statuses', { signal }),
    staleTime: 5 * 60_000,
    refetchOnWindowFocus: false,
  });
/** Work orders a page of the picker's: enough to fill its list twice over, so a scroll is not a request each row. */
export const WORK_ORDER_OPTIONS_PAGE = 20;
/**
 * The Work orders page's list, a page at a time, for the Schedule's Import WO
 * (the office, 2026-12-03: "make it load more as you scroll"). Newest first,
 * by number or address. Read only while the picker is open, and the next page
 * only when its list is scrolled to the end: this app's own API, no provider.
 */
export const useWorkOrderOptions = (search: string, enabled: boolean) =>
  useInfiniteQuery({
    // Under the inspections' key, so whatever refreshes that list refreshes this one.
    queryKey: keys.inspections({ source: 'WORK_ORDER', search, options: true }),
    initialPageParam: 1,
    queryFn: ({ pageParam, signal }) =>
      api<Page<AdminInspection>>(
        `/api/v1/admin/inspections${queryString({
          page: pageParam,
          pageSize: WORK_ORDER_OPTIONS_PAGE,
          search: search || undefined,
          source: 'WORK_ORDER',
        })}`,
        { signal },
      ),
    getNextPageParam: (lastPage) => (lastPage.page < lastPage.totalPages ? lastPage.page + 1 : undefined),
    enabled,
  });
/**
 * How many upcoming inspections have nobody on them: the dashboard's
 * "Unassigned", asked as a one-row page of the same list "Assign now" opens, so
 * the two can never disagree. For the count beside Inspections in the sidebar
 * (console-development). Light on purpose -- one counted row -- because the
 * sidebar is on every page.
 */
export const useUnassignedCount = (enabled: boolean) =>
  useQuery({
    queryKey: keys.inspections({ unassignedOnly: true, page: 1, pageSize: 1, count: true }),
    queryFn: ({ signal }) =>
      api<Page<AdminInspection>>(
        `/api/v1/admin/inspections${queryString({ unassignedOnly: true, page: 1, pageSize: 1 })}`,
        { signal },
      ).then((page) => page.total),
    enabled,
    staleTime: 60_000,
    refetchInterval: 120_000,
  });
export const useInspection = (id: string) =>
  useQuery({
    queryKey: keys.inspection(id),
    queryFn: ({ signal }) => api<AdminInspection>(`/api/v1/admin/inspections/${id}`, { signal }),
    enabled: Boolean(id),
  });
/**
 * Who to call and how to get in at a job's property (2026-12-17): this app's
 * own copies, read once as the job's page opens. It carries the gate and
 * lockbox codes, so it is dropped as the page is left and not kept for the
 * next one.
 */
export const useInspectionOnFile = (id: string) =>
  useQuery({
    queryKey: [...keys.inspection(id), 'on-file'] as const,
    queryFn: ({ signal }) => api<InspectionOnFile>(`/api/v1/admin/inspections/${id}/on-file`, { signal }),
    enabled: Boolean(id),
    staleTime: 60_000,
    gcTime: 0,
    refetchOnWindowFocus: false,
  });
/** The work order behind a handed-over visit, as the maintenance app last sent it. */
export const useInspectionWorkOrder = (id: string) =>
  useQuery({
    queryKey: keys.inspectionWorkOrder(id),
    queryFn: ({ signal }) =>
      api<AdminWorkOrder>(`/api/v1/admin/inspections/${id}/work-order`, { signal }),
    enabled: Boolean(id),
    retry: false,
  });
export const useInspectionAudit = (id: string, page: number) =>
  useQuery({
    queryKey: keys.inspectionAudit(id, page),
    queryFn: ({ signal }) =>
      api<Page<AdminAuditEvent>>(
        `/api/v1/admin/inspections/${id}/audit${queryString({ page, pageSize: 20 })}`,
        { signal },
      ),
    enabled: Boolean(id),
    placeholderData: keepPreviousData,
  });
export const useInspectionMedia = (id: string) =>
  useQuery({
    queryKey: keys.inspectionMedia(id),
    queryFn: ({ signal }) =>
      api<AdminInspectionMedia[]>(`/api/v1/admin/inspections/${id}/media`, { signal }),
    enabled: Boolean(id),
  });
export const useInspectionPhotos = (id: string) =>
  useQuery({
    queryKey: keys.inspectionPhotos(id),
    queryFn: ({ signal }) =>
      api<AdminInspectionPhoto[]>(`/api/v1/admin/inspections/${id}/photos`, { signal }),
    enabled: Boolean(id),
  });
export const useInspectionFindings = (
  id: string,
  page: number,
  reviewStatus = '',
  kind: 'ALL' | 'DEFECTS' | 'SUMMARIES' = 'ALL',
  enabled = true,
) =>
  useQuery({
    queryKey: keys.inspectionFindings(id, page, reviewStatus, kind),
    queryFn: ({ signal }) =>
      api<Page<AdminInspectionFinding>>(
        `/api/v1/admin/inspections/${id}/findings${queryString({
          page,
          pageSize: 20,
          reviewStatus: reviewStatus || undefined,
          kind: kind === 'ALL' ? undefined : kind,
        })}`,
        { signal },
      ),
    enabled: Boolean(id) && enabled,
    placeholderData: keepPreviousData,
  });
/** Compact area index: counts and status only, no media. */
/** Evidence the office has asked the technician to go back and capture. */
export const useEvidenceRequests = (id: string) =>
  useQuery({
    queryKey: keys.evidenceRequests(id),
    queryFn: ({ signal }) =>
      api<AdminEvidenceRequest[]>(`/api/v1/admin/inspections/${id}/evidence-requests`, { signal }),
    enabled: Boolean(id),
  });

export const useAreaEvidenceSummary = (id: string, enabled = true) =>
  useQuery({
    queryKey: keys.areaEvidenceSummary(id),
    queryFn: ({ signal }) =>
      api<AreaEvidenceSummary>(`/api/v1/admin/inspections/${id}/area-evidence-summary`, { signal }),
    enabled: Boolean(id) && enabled,
  });

/**
 * One area's evidence, as a query definition rather than only a hook.
 *
 * The photo viewer walks from one area into the next and reads the next area
 * before it gets there. Sharing the key and the fetch here is what makes that
 * read fill the same cache entry `useAreaEvidence` reads, rather than a second
 * copy of the same bundle.
 */
export const areaEvidenceQuery = (id: string, areaId: string) =>
  queryOptions({
    queryKey: keys.areaEvidence(id, areaId),
    queryFn: ({ signal }) =>
      api<AreaEvidenceBundle>(`/api/v1/admin/inspections/${id}/areas/${areaId}/evidence`, {
        signal,
      }),
  });

/**
 * Evidence for the one open area. Cached per area id, so returning to a
 * previously opened area is served from cache instead of refetching, and a
 * slow response for one area can never paint over another.
 */
export const useAreaEvidence = (id: string, areaId: string | null) => {
  const query = useQuery({
    ...areaEvidenceQuery(id, areaId ?? ''),
    enabled: Boolean(id) && Boolean(areaId),
    // While the AI re-runs on one of this area's recordings, so its new
    // findings arrive without a reload. Nothing else on the bundle changes on
    // its own.
    refetchInterval: (current) =>
      current.state.data?.recordings.some(
        (recording) => recording.analysisRun?.status === 'RUNNING',
      )
        ? 5_000
        : false,
  });
  useRefreshWhenReanalysisEnds(id, query.data);
  return query;
};

/**
 * When an AI re-run in this area ends, everything else counting its findings is
 * stale: the area list's "awaiting review", the page's pending total, the
 * finalize bar and a draft comparison. The poll above reads only this area.
 */
function useRefreshWhenReanalysisEnds(inspectionId: string, bundle: AreaEvidenceBundle | undefined) {
  const client = useQueryClient();
  const running = (bundle?.recordings ?? [])
    .filter((recording) => recording.analysisRun?.status === 'RUNNING')
    .map((recording) => recording.id)
    .join(',');
  const wasRunning = useRef(running);
  useEffect(() => {
    if (wasRunning.current && wasRunning.current !== running)
      void verifyAffectedQueries(client, [keys.inspection(inspectionId)]);
    wasRunning.current = running;
  }, [client, inspectionId, running]);
}

/**
 * Records how one checklist item was found, during review.
 *
 * PUT with the item's complete assessment, so clearing a control clears it on
 * the server rather than leaving a value the report would still print.
 *
 * The area's evidence is refetched rather than patched in place: the assessment
 * is one of the inputs to the area's derived review status, and reconstructing
 * that here would duplicate a rule the server owns.
 */
export const useRecordChecklistItem = (inspectionId: string, areaId: string | null) => {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({
      itemId,
      ...assessment
    }: {
      itemId: string;
      isClean: boolean | null;
      isUndamaged: boolean | null;
      isWorking: boolean | null;
      comment?: string | null;
    }) =>
      api<AreaChecklistEntry>(
        `/api/v1/admin/inspections/${inspectionId}/areas/${areaId}/checklist/${itemId}`,
        { method: 'PUT', body: JSON.stringify(assessment) },
      ),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: keys.areaEvidence(inspectionId, areaId ?? '') });
      void client.invalidateQueries({ queryKey: keys.areaEvidenceSummary(inspectionId) });
    },
  });
};

/**
 * Fills one room's unticked condition rows from what the inspector said.
 *
 * Answered when the room is done (one AI call, a few seconds). Never replaces
 * a person's answer; the server conditions every write on that.
 */
export const useFillAreaFromNarration = (inspectionId: string, areaId: string) => {
  const client = useQueryClient();
  return useMutation({
    mutationFn: () =>
      api<AreaChecklistPrefillResult>(
        `/api/v1/admin/inspections/${inspectionId}/areas/${areaId}/checklist-prefill`,
        { method: 'POST' },
      ),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: keys.areaEvidence(inspectionId, areaId) });
      void client.invalidateQueries({ queryKey: keys.areaEvidenceSummary(inspectionId) });
    },
  });
};

/**
 * Summarizes one room's recordings for the report, answered when it is done.
 * The room's evidence carries the summary, so it is refetched.
 */
export const useSummarizeAreaRecordings = (inspectionId: string, areaId: string) => {
  const client = useQueryClient();
  return useMutation({
    mutationFn: () =>
      api<AreaRecordingSummaryView | null>(
        `/api/v1/admin/inspections/${inspectionId}/areas/${areaId}/recording-summary`,
        { method: 'POST' },
      ),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: keys.areaEvidence(inspectionId, areaId) });
      void client.invalidateQueries({ queryKey: keys.recordingSummaries(inspectionId) });
    },
  });
};

/**
 * Marks one of a room's actions repaired after the walkthrough, or takes the
 * mark back. The report prints it as repaired from then on; the room's
 * evidence and the summaries tab are refetched.
 */
export const useMarkRecordingActionRepaired = (inspectionId: string, areaId: string) => {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: RecordingActionRepairInput) =>
      api<AreaRecordingSummaryView>(
        `/api/v1/admin/inspections/${inspectionId}/areas/${areaId}/recording-summary/repaired`,
        { method: 'PUT', body: JSON.stringify(input) },
      ),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: keys.areaEvidence(inspectionId, areaId) });
      void client.invalidateQueries({ queryKey: keys.recordingSummaries(inspectionId) });
    },
  });
};

/** Every area's summary, for the "Summaries of all areas" tab. */
export const useInspectionRecordingSummaries = (inspectionId: string) =>
  useQuery({
    queryKey: keys.recordingSummaries(inspectionId),
    queryFn: ({ signal }) =>
      api<InspectionRecordingSummaries>(
        `/api/v1/admin/inspections/${inspectionId}/recording-summaries`,
        { signal },
      ),
    enabled: Boolean(inspectionId),
  });

/** Summarizes every room in the background; see `useFillInspectionFromNarration`. */
export const useSummarizeInspectionRecordings = (inspectionId: string) => {
  const client = useQueryClient();
  return useMutation({
    mutationFn: () =>
      api<InspectionRecordingSummaryResult>(
        `/api/v1/admin/inspections/${inspectionId}/recording-summary`,
        { method: 'POST' },
      ),
    onSuccess: () => {
      for (const delay of PREFILL_REFRESH_MS)
        setTimeout(() => {
          void client.invalidateQueries({ queryKey: keys.areaEvidenceSummary(inspectionId) });
        }, delay);
    },
  });
};

/** When the console looks again while every room fills in the background. */
const PREFILL_REFRESH_MS = [15_000, 35_000, 60_000, 100_000, 150_000];

/**
 * Fills every room's unticked rows, in the background.
 *
 * The server answers at once; the rooms finish over a minute or two. The
 * summary key prefixes every area's, so refreshing it a few times brings each
 * room's checklist and the "Checklist 0/8" counts up to date as they land.
 */
export const useFillInspectionFromNarration = (inspectionId: string) => {
  const client = useQueryClient();
  return useMutation({
    mutationFn: () =>
      api<InspectionChecklistPrefillResult>(
        `/api/v1/admin/inspections/${inspectionId}/checklist-prefill`,
        { method: 'POST' },
      ),
    onSuccess: () => {
      for (const delay of PREFILL_REFRESH_MS)
        setTimeout(() => {
          void client.invalidateQueries({ queryKey: keys.areaEvidenceSummary(inspectionId) });
        }, delay);
    },
  });
};

/**
 * Marks an area reviewed, or takes the mark back.
 *
 * A mark shows on the click: the area reads "Reviewed" and the "X of Y
 * reviewed" count moves at once, and the server's answer settles both a moment
 * later. The server stays the judge -- it refuses an area with a finding still
 * awaiting a decision -- and a refusal puts everything back as it was.
 * Withdrawing is not guessed at: what the area falls back to depends on rules
 * the server owns, so that waits for the refetch.
 */
export const useSetAreaReviewed = (inspectionId: string) => {
  const client = useQueryClient();
  const summaryKey = keys.areaEvidenceSummary(inspectionId);
  return useMutation({
    mutationFn: ({ areaId, reviewed }: { areaId: string; reviewed: boolean }) =>
      api<{ areaId: string; review: AreaReviewMark | null }>(
        `/api/v1/admin/inspections/${inspectionId}/areas/${areaId}/review`,
        { method: reviewed ? 'PUT' : 'DELETE' },
      ),
    onMutate: async ({ areaId, reviewed }) => {
      const areaKey = keys.areaEvidence(inspectionId, areaId);
      // Exact: the summary key prefixes every area's, and those can keep loading.
      await client.cancelQueries({ queryKey: summaryKey, exact: true });
      await client.cancelQueries({ queryKey: areaKey, exact: true });
      const previous = {
        summary: client.getQueryData<AreaEvidenceSummary>(summaryKey),
        area: client.getQueryData<AreaEvidenceBundle>(areaKey),
      };
      if (!reviewed) return previous;
      const review: AreaReviewMark = { at: new Date().toISOString(), byName: null, current: true };
      if (previous.summary) {
        const before = previous.summary.areas.find((area) => area.id === areaId);
        client.setQueryData<AreaEvidenceSummary>(summaryKey, {
          ...previous.summary,
          totals: {
            ...previous.summary.totals,
            areasReviewed:
              previous.summary.totals.areasReviewed + (before?.reviewStatus === 'REVIEWED' ? 0 : 1),
          },
          areas: previous.summary.areas.map((area) =>
            area.id === areaId ? { ...area, reviewStatus: 'REVIEWED', review } : area,
          ),
        });
      }
      if (previous.area)
        client.setQueryData<AreaEvidenceBundle>(areaKey, {
          ...previous.area,
          area: { ...previous.area.area, reviewStatus: 'REVIEWED', review },
        });
      return previous;
    },
    onError: (_error, { areaId }, previous) => {
      if (previous?.summary) client.setQueryData(summaryKey, previous.summary);
      if (previous?.area) client.setQueryData(keys.areaEvidence(inspectionId, areaId), previous.area);
    },
    onSettled: (_data, _error, { areaId }) => {
      void client.invalidateQueries({ queryKey: summaryKey, exact: true });
      void client.invalidateQueries({
        queryKey: keys.areaEvidence(inspectionId, areaId),
        exact: true,
      });
      void client.invalidateQueries({ queryKey: ['admin', 'inspection', inspectionId, 'audit'] });
    },
  });
};

/** The links issued for one document of an inspection: its report, or its comparison. */
export const useReportShares = (id: string, kind: ReportShareKind = 'INSPECTION') =>
  useQuery({
    queryKey: keys.reportShares(id, kind),
    queryFn: ({ signal }) =>
      api<AdminReportShare[]>(`/api/v1/admin/inspections/${id}/report-shares?kind=${kind}`, {
        signal,
      }),
    enabled: Boolean(id),
  });
export const useInspectionAreas = (id: string, enabled = true) =>
  useQuery({
    queryKey: keys.inspectionAreas(id),
    queryFn: ({ signal }) =>
      api<AdminInspectionArea[]>(`/api/v1/admin/inspections/${id}/areas`, { signal }),
    enabled: Boolean(id) && enabled,
  });
export const useInspectionComparison = (id: string, enabled = true) =>
  useQuery({
    queryKey: keys.inspectionComparison(id),
    queryFn: ({ signal }) =>
      api<AdminInspectionComparison | null>(`/api/v1/admin/inspections/${id}/comparison`, {
        signal,
      }),
    enabled: Boolean(id) && enabled,
  });
export const useInspectionPets = (id: string, enabled = true) =>
  useQuery({
    queryKey: keys.inspectionPets(id),
    queryFn: ({ signal }) =>
      api<AdminInspectionPets>(`/api/v1/admin/inspections/${id}/pets`, { signal }),
    enabled: Boolean(id) && enabled,
  });
export const useInspectionCharges = (id: string, enabled = true) =>
  useQuery({
    queryKey: keys.inspectionCharges(id),
    queryFn: ({ signal }) =>
      api<AdminCharge[]>(`/api/v1/admin/inspections/${id}/charges`, { signal }),
    enabled: Boolean(id) && enabled,
  });
export const useChargeReport = (id: string, enabled = true) =>
  useQuery({
    queryKey: keys.chargeReport(id),
    queryFn: ({ signal }) =>
      api<AdminChargeReport>(`/api/v1/admin/inspections/${id}/charge-report`, { signal }),
    enabled: Boolean(id) && enabled,
  });
/** Move-in beside move-out, as one printable document. */
export const useComparisonReport = (id: string, enabled = true) =>
  useQuery({
    queryKey: keys.comparisonReport(id),
    queryFn: ({ signal }) =>
      api<ComparisonReport>(`/api/v1/admin/inspections/${id}/comparison-report`, { signal }),
    enabled: Boolean(id) && enabled,
  });
export const useChargeRules = (enabled = true) =>
  useQuery({
    queryKey: keys.chargeRules,
    queryFn: ({ signal }) => api<AdminChargeRule[]>('/api/v1/admin/charge-rules', { signal }),
    enabled,
  });
/**
 * Every technician's last known position.
 *
 * Polled rather than pushed, for now. The realtime gateway could broadcast
 * these — the console already holds that socket — but that is the live-movement
 * stage; a minute-old view of where everyone is answers the question this page
 * exists for, and polling cannot get stuck in a state a reconnect has to fix.
 */
export const useTechnicianLocations = (enabled = true) =>
  useQuery({
    queryKey: keys.technicianLocations,
    queryFn: ({ signal }) =>
      api<TechnicianPosition[]>('/api/v1/admin/technician-locations', { signal }),
    // A safety net, not the mechanism. Positions and whether each app is open
    // arrive over the socket (`technician:position`, `technician:presence`), so
    // this exists for the case the socket has quietly gone away — which looks
    // identical to nobody moving. A minute rather than five: two consoles
    // fetching five minutes apart showed one technician online on one and
    // offline on the other.
    refetchInterval: 60_000,
    enabled,
  });
/** The fixes that came over the socket for each technician, by technician id. */
export type LiveFixesByTechnician = Readonly<Record<string, readonly LiveFix[]>>;

const NO_LIVE_FIXES: LiveFixesByTechnician = {};

/**
 * Each technician's fixes from the last few minutes, as they came over the
 * socket: what the map draws the live end of their line through, between
 * fetches of the trail (2026-12-10). See `withLiveFixes`.
 *
 * Never fetched -- there is nothing to ask the server for that the trail does
 * not already hold. `realtime.tsx` writes it as each position arrives; this
 * only reads it, and hands back what is held rather than emptying it.
 */
export const useTechnicianLiveFixes = (enabled = true): LiveFixesByTechnician => {
  const queryClient = useQueryClient();
  return (
    useQuery({
      queryKey: keys.technicianLiveFixes,
      queryFn: () =>
        queryClient.getQueryData<LiveFixesByTechnician>(keys.technicianLiveFixes) ?? NO_LIVE_FIXES,
      initialData: NO_LIVE_FIXES,
      staleTime: Number.POSITIVE_INFINITY,
      enabled,
    }).data ?? NO_LIVE_FIXES
  );
};
/**
 * Every technician's phone: whether the app is open, when it last was, and
 * what the phone says about recording (2026-12-08).
 *
 * Beside the positions because a phone that has never sent a position has no
 * row among them, and that is the phone the office most needs a reason for.
 * The same minute as the positions, for the same reason: it is the safety net
 * under the socket's `technician:presence`.
 */
export const useTechnicianPhones = (enabled = true) =>
  useQuery({
    queryKey: keys.technicianPhones,
    queryFn: ({ signal }) => api<TechnicianPhone[]>('/api/v1/admin/technician-phones', { signal }),
    refetchInterval: 60_000,
    enabled,
  });
/**
 * Where the properties are.
 *
 * No refetch interval, unlike the technician positions beside it: a building
 * does not move. New rows appear only when the sync adds a property and the
 * geocoder places it, which is hours of work at the fastest — so this is
 * fetched once and left alone.
 */
export const usePropertyLocations = (enabled = true) =>
  useQuery({
    queryKey: keys.propertyLocations,
    queryFn: ({ signal }) => api<PropertyPosition[]>('/api/v1/admin/property-locations', { signal }),
    staleTime: 30 * 60_000,
    enabled,
  });
/**
 * A technician's day, ordered from where they are now.
 *
 * Refetched on an interval because the route starts at a live position: as the
 * technician drives, the remaining order and the times change. Slower than the
 * position feed itself, because re-ordering the same stops every few seconds
 * would make the panel restless without telling anybody anything new.
 */
/**
 * Who is working today and which properties are theirs.
 *
 * Refetched slowly. Assignments change when the office moves work, not minute
 * to minute — unlike positions, which arrive over the socket. Polling this at
 * the same rate would spend requests to be told the same roster.
 *
 * The technician map asks every minute while it is on today (`everyMs`): it
 * places somebody whose phone gives no position at the visit they pressed Start
 * on, and nothing over the socket says a visit was started, so five minutes
 * would leave them off the map that long. A read of our own database, with no
 * provider behind it.
 */
export const useMapAssignments = (date: string, enabled = true, everyMs = 5 * 60_000) =>
  useQuery({
    queryKey: keys.mapAssignments(date),
    queryFn: ({ signal }) =>
      api<TechnicianAssignments[]>(`/api/v1/admin/map/assignments${queryString({ date })}`, {
        signal,
      }),
    refetchInterval: everyMs,
    enabled,
  });
/**
 * A technician's route, refreshed every thirty seconds.
 *
 * That was every two minutes, and each refresh redrew the route through Google
 * -- two billed requests -- whether anything had changed or not. The server now
 * keeps the drawn route and redraws only on a material change, so a refresh
 * that finds nothing new costs nothing. Polling faster is what buys the live
 * feel; the cost is capped where it is decided.
 */
export const useTechnicianRoute = (id: string, date: string, enabled = true) =>
  useQuery({
    queryKey: keys.technicianRoute(id, date),
    queryFn: ({ signal }) =>
      api<TechnicianRoute>(
        `/api/v1/admin/technicians/${id}/route${queryString({ date })}`,
        { signal },
      ),
    refetchInterval: 30_000,
    enabled,
  });
/**
 * What a technician's day has actually come to, so far.
 *
 * Two minutes, matching the route beside it. Faster would be spending requests
 * to watch a number that moves in minutes: the visit somebody is inside of is
 * still happening, and refreshing it every few seconds only makes the figure
 * jitter while it climbs.
 */
export const useTechnicianTimeline = (id: string, date: string, enabled = true) =>
  useQuery({
    queryKey: keys.technicianTimeline(id, date),
    queryFn: ({ signal }) =>
      api<TechnicianDayTimeline>(
        `/api/v1/admin/technicians/${id}/timeline${queryString({ date })}`,
        { signal },
      ),
    // As often as the route. The arrival at each stop and the time on site come
    // from here now, and a forecast that moves every two minutes does not
    // follow anybody.
    refetchInterval: 30_000,
    enabled,
  });
/**
 * The answers that have arrived, in the order asked. A module-level function on
 * purpose: `useQueries` re-runs `combine` only when a result changes if it is
 * handed the same function every render, and the map page renders on every
 * position the socket delivers.
 */
function arrived<T>(results: readonly { data?: T }[]): T[] {
  return results.flatMap((result) => (result.data ? [result.data] : []));
}
const arrivedTrails = (results: readonly { data?: TechnicianTrail }[]) => arrived(results);
const arrivedRoutes = (results: readonly { data?: TechnicianRoute }[]) => arrived(results);
/**
 * Where each technician on the map actually went that day, one request each.
 *
 * Every minute while the day is today -- the line grows as they drive, and the
 * live position carries it on between fetches -- and only rarely for a day that
 * is over, which changes only if a phone out of signal catches up.
 */
export const useTechnicianTrails = (ids: readonly string[], date: string, today: boolean, enabled = true) =>
  useQueries({
    queries: ids.map((id) => ({
      queryKey: keys.technicianTrail(id, date),
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        api<TechnicianTrail>(`/api/v1/admin/technicians/${id}/trail${queryString({ date })}`, {
          signal,
        }),
      refetchInterval: today ? 60_000 : (false as const),
      staleTime: today ? 30_000 : 10 * 60_000,
      enabled,
    })),
    combine: arrivedTrails,
  });
/**
 * Everybody's planned drive through the day's properties, for the map's dashed
 * lines.
 *
 * Asked for as context (`follow=false`): the server redraws one of these only
 * when that technician's day changes -- a stop finished, work moved, their
 * start changing kind -- and never for leaving the line, which is what
 * following someone costs. Following everybody would be a billed matrix and
 * drive per technician every time one of them took another road.
 * The map still cuts each line at the live position while they are on it, so
 * the part already driven drops away. The selected technician's route is
 * `useTechnicianRoute`, which does follow.
 */
export const useTechnicianRoutes = (ids: readonly string[], date: string, enabled = true) =>
  useQueries({
    queries: ids.map((id) => ({
      queryKey: keys.technicianContextRoute(id, date),
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        api<TechnicianRoute>(
          `/api/v1/admin/technicians/${id}/route${queryString({ date, follow: 'false' })}`,
          { signal },
        ),
      refetchInterval: 60_000,
      enabled,
    })),
    combine: arrivedRoutes,
  });
/**
 * A Texas day's visits nobody is assigned to, for the technician map's
 * "+ Add visit" (the office, 2026-10-02). Under the inspections key, so an
 * assignment made anywhere -- including from the map -- refreshes it.
 */
export const useUnassignedOnDay = (date: string, enabled = true) => {
  // The day itself. `scheduledAt` is a date, so a range of Texas instants
  // around it reached into the next day's visits as well (2026-10-07).
  const query = { page: 1, pageSize: 100, unassignedOnly: true, scheduledOn: date };
  return useQuery({
    queryKey: keys.inspections(query),
    queryFn: ({ signal }) =>
      api<Page<AdminInspection>>(`/api/v1/admin/inspections${queryString(query)}`, { signal }),
    enabled: enabled && /^\d{4}-\d{2}-\d{2}$/.test(date),
  });
};
/**
 * Everything on the technician map that a change to one technician's day
 * moves: who has what, their route -- followed and context alike, both under
 * `technician-route` -- and their timeline. `refreshInspection` re-reads the
 * inspection lists but not these, and the map's day refetches only every five
 * minutes, so a visit taken off or added from the map would otherwise linger.
 */
export function useRefreshMapDay() {
  const client = useQueryClient();
  return useCallback(
    (date: string, technicianId: string) => {
      void client.invalidateQueries({ queryKey: keys.mapAssignments(date) });
      void client.invalidateQueries({ queryKey: ['technician-route', technicianId, date] });
      void client.invalidateQueries({ queryKey: keys.technicianTimeline(technicianId, date) });
    },
    [client],
  );
}
export const useAssignments = (query: Record<string, string | number | boolean | undefined>) =>
  useQuery({
    queryKey: keys.assignments(query),
    queryFn: ({ signal }) =>
      api<Page<AdminAssignmentListItem>>(`/api/v1/admin/assignments${queryString(query)}`, {
        signal,
      }),
    placeholderData: keepPreviousData,
  });
/**
 * Refetched on a timer because these rows carry presence.
 *
 * Everything else here is fine being a minute stale; "is this person online
 * right now" is not, and a dot that goes on claiming someone is connected long
 * after they left is worse than no dot. Thirty seconds is the coarsest interval
 * at which the answer still means "now"; `refetchIntervalInBackground` is left
 * off, so a console nobody is looking at stops asking.
 */
const PRESENCE_REFRESH_MS = 30_000;

export const useTechnicians = (query: Record<string, string | number | boolean | undefined>, enabled = true) =>
  useQuery({
    queryKey: keys.technicians(query),
    queryFn: ({ signal }) =>
      api<Page<AdminTechnician>>(`/api/v1/admin/technicians${queryString(query)}`, { signal }),
    placeholderData: keepPreviousData,
    refetchInterval: PRESENCE_REFRESH_MS,
    // Not asked for by a window whose reader may not assign anybody.
    enabled,
  });
export const useTechnician = (id: string) =>
  useQuery({
    queryKey: keys.technician(id),
    queryFn: ({ signal }) => api<AdminTechnician>(`/api/v1/admin/technicians/${id}`, { signal }),
    enabled: Boolean(id),
  });
export const useUsers = (query: Record<string, string | number | boolean | undefined>) =>
  useQuery({
    queryKey: keys.users(query),
    queryFn: ({ signal }) =>
      api<Page<AdminUser>>(`/api/v1/admin/access/users${queryString(query)}`, { signal }),
    placeholderData: keepPreviousData,
    refetchInterval: PRESENCE_REFRESH_MS,
  });
export const useUser = (id: string) =>
  useQuery({
    queryKey: keys.user(id),
    queryFn: ({ signal }) => api<AdminUserDetail>(`/api/v1/admin/access/users/${id}`, { signal }),
    enabled: Boolean(id),
  });
/**
 * What deleting an account would cost, fetched only once the confirmation is
 * open.
 *
 * Deliberately not cached with the account itself: it counts live inspection
 * records, and a stale answer here would either hide a blocker or promise to
 * release inspections that have since been reassigned. `staleTime: 0` so
 * reopening the dialog asks again.
 */
export const useAccountDeletionPreflight = (
  scope: 'CONSOLE' | 'TECHNICIAN',
  id: string,
  enabled: boolean,
) =>
  useQuery({
    queryKey: keys.accountDeletionPreflight(scope, id),
    queryFn: ({ signal }) =>
      api<AccountDeletionPreflight>(
        scope === 'TECHNICIAN'
          ? `/api/v1/admin/technicians/${id}/deletion-preflight`
          : `/api/v1/admin/access/users/${id}/deletion-preflight`,
        { signal },
      ),
    enabled: enabled && Boolean(id),
    staleTime: 0,
    gcTime: 0,
  });
/**
 * A short-lived signed playback URL for one recording.
 *
 * Fetched only when a viewer actually opens the recording — a signed token is
 * minted per request, so requesting one for every thumbnail on an area page
 * would mint dozens nobody uses.
 *
 * `staleTime` sits under the token's own lifetime so react-query re-requests
 * before it lapses rather than handing the player a dead URL mid-recording.
 */
export const useVideoPlayback = (mediaId: string, enabled = true) =>
  useQuery({
    queryKey: keys.videoPlayback(mediaId),
    queryFn: ({ signal }) =>
      api<VideoPlayback>(`/api/v1/inspection-videos/${mediaId}/playback`, { signal }),
    enabled: enabled && Boolean(mediaId),
    staleTime: 60 * 60_000,
    // Never persisted: a stored playback token would outlive its expiry.
    gcTime: 0,
    retry: 1,
  });
/**
 * A recording's narration word for word, read beside the video.
 *
 * Asked again every fifteen seconds while the server is still transcribing, so
 * a reviewer who opens the area as the recording lands sees it fill in; once it
 * is done it does not change, so it is kept for the session.
 */
export const useRecordingTranscript = (mediaId: string, enabled = true) =>
  useQuery({
    queryKey: keys.recordingTranscript(mediaId),
    queryFn: ({ signal }) =>
      api<RecordingTranscript>(`/api/v1/inspection-videos/${mediaId}/transcript`, { signal }),
    enabled: enabled && Boolean(mediaId),
    staleTime: Number.POSITIVE_INFINITY,
    refetchInterval: (query) => {
      const status = query.state.data?.status;
      return status === 'PENDING' || status === 'RUNNING' ? 15_000 : false;
    },
    retry: 1,
  });
export const useRoles = (query: Record<string, string | number | boolean | undefined>) =>
  useQuery({
    queryKey: keys.roles(query),
    queryFn: ({ signal }) =>
      api<Page<AdminRoleSummary>>(`/api/v1/admin/access/roles${queryString(query)}`, { signal }),
    placeholderData: keepPreviousData,
  });
export const useRole = (id: string) =>
  useQuery({
    queryKey: keys.role(id),
    queryFn: ({ signal }) => api<AdminRole>(`/api/v1/admin/access/roles/${id}`, { signal }),
    enabled: Boolean(id),
  });
export const usePermissionCatalog = () =>
  useQuery({
    queryKey: keys.permissionCatalog,
    queryFn: ({ signal }) =>
      api<{ groups: PermissionGroup[]; keys: string[] }>('/api/v1/admin/access/permissions', {
        signal,
      }),
    staleTime: 10 * 60 * 1000,
  });
export interface PropertywareSchedule {
  enabled: boolean;
  organizationConfigured: boolean;
  jobs: Array<{
    mode: 'incremental' | 'reconciliation';
    cron: string | null;
    scheduled: boolean;
    nextRunAt: string | null;
  }>;
}
export const useSyncSchedule = () =>
  useQuery({
    queryKey: keys.propertywareSchedule,
    queryFn: ({ signal }) =>
      api<PropertywareSchedule>('/api/v1/admin/integrations/propertyware/schedule', { signal }),
  });
export const usePropertywareStatus = () =>
  useQuery({
    queryKey: keys.propertyware,
    queryFn: ({ signal }) =>
      api<Record<string, unknown>>('/api/v1/admin/integrations/propertyware/status', { signal }),
    refetchInterval: (query) => {
      const status = (query.state.data as { lastRun?: { status?: string } } | undefined)?.lastRun
        ?.status;
      // Keep polling while a run is actively pending or running so the live
      // indicator resolves on its own.
      return status === 'RUNNING' || status === 'PENDING' ? 5_000 : false;
    },
  });
/** One area's worth of what the report said, as the console shows it. */
export interface ImportSummaryArea {
  name: string;
  items: number;
  assessed: number;
  photos: number;
  defects: Array<{ item: string; comment: string | null; failed: string[] }>;
}

export interface ImportJob {
  id: string;
  status: 'PENDING' | 'RUNNING' | 'COMPLETED' | 'FAILED';
  method: string;
  provider: string | null;
  errorCode: string | null;
  inspectionId: string | null;
  /** Set once the evidence has actually been written, not merely read. */
  committedAt: string | null;
  summary: {
    inspector: string | null;
    template: string | null;
    reportDate: string | null;
    areas: ImportSummaryArea[];
    totals: { areas: number; items: number; photos: number; defects: number };
    needsReview: {
      lowConfidenceLabels: Array<{
        area: string;
        sourceLabel: string;
        matched: string | null;
        score: number;
      }>;
      unrecognisedRows: Array<{ area: string; page: number; text: string }>;
      photosWithoutSubject: number;
    };
  } | null;
}

/**
 * A report being read, followed until it is.
 *
 * Polled rather than pushed, and only while the answer can still change: a
 * finished job stops the interval, so a preview left open overnight is not
 * asking the API about it every two seconds until morning.
 *
 * The reading happens on the server, so this survives the page. Somebody who
 * closes the tab can open it again on the same job and see the result.
 */
/** One line in the dock: an import still working, anywhere in the console. */
export interface RunningImport {
  id: string;
  inspectionId: string | null;
  status: ImportJob['status'];
  /**
   * What to say about this one.
   *
   * Three answers, not two: a row leaving the list means the report was written
   * in, *or* that it failed. Naming the outcome is what lets the notification
   * be true rather than cheerful.
   */
  state: 'READING' | 'IMPORTED' | 'FAILED';
  errorCode: string | null;
  /** Always false now that a read report is written in immediately. Kept so a
   * console built against the older contract keeps working. */
  awaitingReview: boolean;
  address: string | null;
  inspectionType: string | null;
  /**
   * The inspection the import was started from.
   *
   * Differs from `inspectionId` when the report's own date is more than a
   * fortnight from that inspection's schedule: the report describes another
   * walkthrough and was written into that one's inspection instead. Null on
   * imports from before this was recorded.
   */
  requestedInspectionId: string | null;
  /** The scheduled day of the inspection the report was written into. */
  scheduledAt: string | null;
}

/**
 * Every import still working, across the organization.
 *
 * Seeding a backlog means starting an import and going straight to the next
 * property, so what is running has to be visible from anywhere — a spinner that
 * only exists on the page that started it is the same mistake as a job id that
 * only existed inside a dialog.
 */
export const useRunningImports = () =>
  useQuery({
    queryKey: keys.runningImports,
    queryFn: ({ signal }) =>
      api<RunningImport[]>('/api/v1/admin/inspection-imports/running', { signal }),
    // Only while something is actually working. A list holding nothing but
    // finished rows stops polling — they are there to be announced once, not
    // watched.
    refetchInterval: (query) =>
      query.state.data?.some((job) => job.state === 'READING') ? 3_000 : false,
  });

/** Is an import running against this inspection, whoever started it? */
const importIsBusy = (job: ImportJob | null | undefined) => {
  if (!job || job.committedAt) return false;
  if (job.status === 'RUNNING' || job.status === 'PENDING') return true;
  // Read, and now writing: the read completed but nothing has been committed
  // and nothing has gone wrong.
  return job.status === 'COMPLETED' && !job.errorCode;
};

/**
 * The import attached to this inspection, if any.
 *
 * Both halves of an import run detached on the server, so nobody has ever
 * needed to watch one — but the job id used to live only inside the dialog
 * that started it, which made closing the dialog *look* like giving up. This
 * asks the inspection instead, so any page can show what is happening and a
 * reopened dialog picks the job back up.
 */
export const useActiveInspectionImport = (inspectionId: string | null) =>
  useQuery({
    queryKey: keys.activeInspectionImport(inspectionId ?? 'none'),
    enabled: Boolean(inspectionId),
    queryFn: ({ signal }) =>
      api<ImportJob | null>(`/api/v1/admin/inspections/${inspectionId}/inspection-import`, {
        signal,
      }),
    // Slower than the dialog's own poll: this one runs while somebody is
    // reading the page rather than watching a progress bar, and it exists to
    // say "something is happening here", not to animate it.
    refetchInterval: (query) => (importIsBusy(query.state.data) ? 5_000 : false),
  });

export const useInspectionImportJob = (jobId: string | null) =>
  useQuery({
    queryKey: keys.inspectionImport(jobId ?? 'none'),
    enabled: Boolean(jobId),
    queryFn: ({ signal }) =>
      api<ImportJob>(`/api/v1/admin/inspection-imports/${jobId}`, { signal }),
    refetchInterval: (query) => {
      const job = query.state.data;
      if (!job) return false;
      // Still reading.
      if (job.status === 'RUNNING' || job.status === 'PENDING') return 2_000;
      // Read, and now writing: no `committedAt` yet and nothing has gone wrong.
      if (job.status === 'COMPLETED' && !job.committedAt && !job.errorCode) return 2_000;
      return false;
    },
  });

export const useSyncRuns = () =>
  useQuery({
    queryKey: keys.syncRuns,
    queryFn: ({ signal }) =>
      api<Page<PropertywareSyncRun>>(
        '/api/v1/admin/integrations/propertyware/sync-runs?page=1&pageSize=25',
        { signal },
      ),
    select: (data) => data.items,
    refetchInterval: (query) =>
      query.state.data?.items.some((run) => run.status === 'RUNNING' || run.status === 'PENDING')
        ? 5_000
        : false,
  });
export const useSyncErrors = (runId: string, page: number) =>
  useQuery({
    queryKey: keys.syncErrors(runId, page),
    queryFn: ({ signal }) =>
      api<Page<PropertywareSyncError>>(
        `/api/v1/admin/integrations/propertyware/sync-runs/${runId}/errors${queryString({
          page,
          pageSize: 25,
        })}`,
        { signal },
      ),
    enabled: Boolean(runId),
    placeholderData: keepPreviousData,
  });
const JOBBER = '/api/v1/admin/integrations/jobber';

/**
 * Jobber connection and background-schedule state.
 *
 * Polled on two different clocks. While a run is in flight the page is showing
 * live progress, so it follows closely; the rest of the time it only has to
 * notice that a scheduled run happened, and the schedule itself is a countdown
 * the client can tick on its own without asking the server.
 */
/**
 * One Texas day, the console's inspections beside the Jobber visits the sync
 * last stored. Read-only and cheap on the server (stored rows, no Jobber call),
 * so it follows the sync's own five-minute rhythm rather than polling harder.
 */
export const jobberDayQuery = (date: string) => ({
  queryKey: keys.jobberDay(date),
  queryFn: ({ signal }: { signal: AbortSignal }) =>
    api<JobberDayComparison>(`${JOBBER}/day${queryString({ date })}`, { signal }),
  refetchInterval: 60_000,
});
export const useJobberDay = (date: string, enabled = true) =>
  useQuery({ ...jobberDayQuery(date), enabled });

/**
 * Jobber's Unscheduled list (2026-12-10): the visits with no day, and who is
 * on each. This app's own copies -- no call to Jobber. Read for the Schedule's
 * Unscheduled button and its panel, at the pace of the button's other count.
 */
export const useJobberUnscheduled = (enabled = true) =>
  useQuery({
    queryKey: keys.jobberUnscheduled,
    queryFn: ({ signal }) => api<JobberUnscheduled>(`${JOBBER}/unscheduled`, { signal }),
    enabled,
    staleTime: 60_000,
    refetchInterval: 120_000,
  });

/**
 * One visit's "Visit details", read from Jobber only while the window is open
 * (2026-11-25). The server keeps a visit five minutes and caps a day's reads;
 * here it is read once an open -- no polling, no refetch on focus.
 */
export const useJobberVisitDetails = (jobberVisitId: string | null, enabled: boolean) =>
  useQuery({
    queryKey: keys.jobberVisitDetails(jobberVisitId ?? ''),
    queryFn: ({ signal }) =>
      api<JobberVisitDetails>(`${JOBBER}/day/visits/${encodeURIComponent(jobberVisitId!)}/details`, { signal }),
    enabled: enabled && Boolean(jobberVisitId),
    staleTime: 5 * 60_000,
    refetchOnWindowFocus: false,
    retry: false,
  });

/**
 * The actions on a difference with Jobber. Each queues through the
 * integration's own outbox or re-reads one visit; the server refuses what does
 * not make sense (pushes off, wrong state, missing permission) and says why.
 */
export type JobberDayAction =
  | { action: 'push'; inspectionId: string; technician?: boolean }
  | { action: 'take-jobber'; inspectionId: string }
  | { action: 'create-inspection'; jobberVisitId: string }
  | { action: 'cancel-in-jobber'; inspectionId: string }
  | { action: 'complete-in-jobber'; inspectionId: string };

export const useJobberDayAction = () => {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ action, ...body }: JobberDayAction) =>
      api<Record<string, unknown>>(`${JOBBER}/day/${action}`, { method: 'POST', body: JSON.stringify(body) }),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ['admin', 'jobber'] });
      void client.invalidateQueries({ queryKey: ['admin', 'inspections'] });
    },
  });
};

export const useJobberConnection = () =>
  useQuery({
    queryKey: keys.jobber,
    queryFn: ({ signal }) => api<JobberConnection>(`${JOBBER}/connection`, { signal }),
    refetchInterval: (query) => (query.state.data?.syncInProgress ? 2_000 : 30_000),
  });

/**
 * Jobber properties waiting on a person.
 *
 * Polled while the page is open: the sync runs on its own schedule, so a queue
 * left open would otherwise show a snapshot from whenever it was loaded and
 * quietly hide work that arrived since.
 */
export const useJobberQueue = () =>
  useQuery({
    queryKey: keys.jobberQueue,
    queryFn: ({ signal }) =>
      api<JobberPropertyLink[]>(`${JOBBER}/property-links/queue?limit=100`, { signal }),
    refetchInterval: 60_000,
  });

/**
 * People Jobber assigns work to who are not technicians here.
 *
 * Polled like the other two queues: the sync runs on its own schedule, and a
 * queue left open would otherwise hide work that arrived since it loaded.
 */
export const useJobberAssignees = () =>
  useQuery({
    queryKey: keys.jobberAssignees,
    queryFn: ({ signal }) => api<JobberAssignee[]>(`${JOBBER}/assignee-queue?limit=100`, { signal }),
    refetchInterval: 60_000,
  });

/**
 * The last daily check that work here and in Jobber agree (2026-12-04). The
 * server makes it once a day; a refetch now and then only picks up a check
 * somebody else ran from another console.
 */
export const useJobberMismatches = () =>
  useQuery({
    queryKey: keys.jobberMismatches,
    queryFn: ({ signal }) => api<{ check: JobberMismatchCheck | null }>(`${JOBBER}/mismatches`, { signal }),
    refetchInterval: 5 * 60_000,
  });

export const useJobberVisitImports = () =>
  useQuery({
    queryKey: keys.jobberVisitImports,
    queryFn: ({ signal }) =>
      api<JobberVisitImport[]>(`${JOBBER}/visit-imports?limit=100`, { signal }),
    refetchInterval: 60_000,
  });

export function useJobberMutations() {
  const client = useQueryClient();
  // Linking a property releases the visits held behind it, so the visit list is
  // as stale as the queue after every one of these.
  const refresh = () =>
    void verifyAffectedQueries(client, [
      keys.jobber,
      keys.jobberQueue,
      keys.jobberVisitImports,
      keys.inspectionsRoot,
    ]);
  return {
    authorize: useMutation({
      mutationFn: () =>
        api<{ authorizationUrl: string }>(`${JOBBER}/oauth/authorize`, { method: 'POST' }),
    }),
    disconnect: useMutation({
      mutationFn: () => api<unknown>(`${JOBBER}/disconnect`, { method: 'POST' }),
      onSuccess: refresh,
    }),
    sync: useMutation({
      mutationFn: () => api<JobberSyncResult>(`${JOBBER}/sync`, { method: 'POST' }),
      onSuccess: refresh,
    }),
    link: useMutation({
      mutationFn: (input: {
        linkId: string;
        buildingId: string;
        unitId?: string;
        leaseId?: string;
      }) =>
        api<{ id: string; releasedVisits: number }>(
          `${JOBBER}/property-links/${input.linkId}/link`,
          {
            method: 'POST',
            body: JSON.stringify({
              buildingId: input.buildingId,
              unitId: input.unitId,
              leaseId: input.leaseId,
            }),
          },
        ),
      onSuccess: refresh,
    }),
    ignore: useMutation({
      mutationFn: (input: { linkId: string; reason?: string }) =>
        api<unknown>(`${JOBBER}/property-links/${input.linkId}/ignore`, {
          method: 'POST',
          body: JSON.stringify({ reason: input.reason }),
        }),
      onSuccess: refresh,
    }),
    /** The daily check, run now: its answer replaces the one on screen. */
    checkMismatches: useMutation({
      mutationFn: () =>
        api<{ check: JobberMismatchCheck | null }>(`${JOBBER}/mismatches/check`, { method: 'POST' }),
      onSuccess: (data) => client.setQueryData(keys.jobberMismatches, data),
    }),
  };
}

export const useProviders = () =>
  useQuery({
    queryKey: keys.providers,
    queryFn: ({ signal }) =>
      api<{ providers: ProviderReadiness[]; checkedAt: string }>(
        '/api/v1/admin/integrations/providers/status',
        { signal },
      ),
  });

export const useTestMail = () =>
  useMutation({
    mutationFn: (recipientEmail: string) =>
      api<MailDeliveryResult>('/api/v1/admin/integrations/mail/test', {
        method: 'POST',
        body: JSON.stringify({ recipientEmail }),
      }),
  });

export const useAiSettings = () =>
  useQuery({
    queryKey: keys.aiSettings,
    queryFn: ({ signal }) => api<AiSettings>('/api/v1/admin/ai/settings', { signal }),
  });

/** The office's house rules for the AI, and the versions before them. */
export const useAiGuidance = () =>
  useQuery({
    queryKey: keys.aiGuidance,
    queryFn: ({ signal }) => api<AiGuidanceHistory>('/api/v1/admin/ai/guidance', { signal }),
  });

/** Recordings with decided findings, to try draft rules on. Only asked for when shown. */
export const useAiGuidanceSamples = (enabled: boolean) =>
  useQuery({
    queryKey: keys.aiGuidanceSamples,
    queryFn: ({ signal }) =>
      api<AiGuidanceSample[]>('/api/v1/admin/ai/guidance/samples', { signal }),
    enabled,
  });

/** How the AI's findings fared with the office over the last `days`. */
export const useAiScorecard = (days: number) =>
  useQuery({
    queryKey: keys.aiScorecard(days),
    queryFn: ({ signal }) => api<AiScorecard>(`/api/v1/admin/ai/scorecard?days=${days}`, { signal }),
  });

/**
 * The recent test runs. Asked again every few seconds while one is running, so
 * its progress shows without anybody refreshing.
 */
export const useAiEvaluations = () =>
  useQuery({
    queryKey: keys.aiEvaluations,
    queryFn: ({ signal }) => api<AiEvaluationRunSummary[]>('/api/v1/admin/ai/evaluations', { signal }),
    refetchInterval: (query) =>
      query.state.data?.some((run) => run.status === 'RUNNING') ? 4000 : false,
  });

/** One run with each recording's result, asked for when it is opened. */
export const useAiEvaluation = (id: string | null) =>
  useQuery({
    queryKey: keys.aiEvaluation(id ?? ''),
    queryFn: ({ signal }) => api<AiEvaluationRun>(`/api/v1/admin/ai/evaluations/${id}`, { signal }),
    enabled: Boolean(id),
    refetchInterval: (query) => (query.state.data?.status === 'RUNNING' ? 4000 : false),
  });

export function useAiGuidanceMutations() {
  const client = useQueryClient();
  return {
    save: useMutation({
      mutationFn: (text: string) =>
        api<AiGuidanceSaveResult>('/api/v1/admin/ai/guidance', {
          method: 'PUT',
          body: JSON.stringify({ text }),
        }),
      onSuccess: (data) => client.setQueryData(keys.aiGuidance, data),
    }),
    /**
     * What the analysis would find in one recording under these rules. Costs a
     * model call and stores nothing but the usage.
     */
    preview: useMutation({
      mutationFn: ({ mediaId, houseRules }: { mediaId: string; houseRules: string }) =>
        api<AiAnalysisPreview>(`/api/v1/inspection-videos/${mediaId}/preview-analysis`, {
          method: 'POST',
          body: JSON.stringify({ houseRules }),
        }),
    }),
    /**
     * Run the rules as typed on the recent recordings the office decided. One
     * analysis per recording; the run goes on after this answers.
     */
    startTestRun: useMutation({
      mutationFn: (houseRules: string) =>
        api<AiEvaluationRun>('/api/v1/admin/ai/evaluations', {
          method: 'POST',
          body: JSON.stringify({ houseRules }),
        }),
      onSuccess: () => void client.invalidateQueries({ queryKey: keys.aiEvaluations }),
    }),
  };
}

export function useAiSettingsMutations() {
  const client = useQueryClient();
  const refresh = (data: AiSettings) => client.setQueryData(keys.aiSettings, data);
  return {
    setActiveProvider: useMutation({
      mutationFn: (activeProvider: AiProviderName) =>
        api<AiSettings>('/api/v1/admin/ai/settings/routing', {
          method: 'PATCH',
          body: JSON.stringify({ activeProvider }),
        }),
      onSuccess: refresh,
    }),
    /** Whether the AI checks findings against the recording's frames. */
    setVisualReview: useMutation({
      mutationFn: (enabled: boolean) =>
        api<AiSettings>('/api/v1/admin/ai/settings/visual-review', {
          method: 'PATCH',
          body: JSON.stringify({ enabled }),
        }),
      onSuccess: refresh,
    }),
    updateProvider: useMutation({
      mutationFn: ({
        provider,
        modelId,
        apiKey,
        clearApiKey,
        monthlyTokenBudget,
      }: {
        provider: AiProviderName;
        modelId: string;
        apiKey?: string;
        clearApiKey?: boolean;
        monthlyTokenBudget?: number | null;
      }) =>
        api<AiSettings>(`/api/v1/admin/ai/providers/${provider}`, {
          method: 'PATCH',
          body: JSON.stringify({ modelId, apiKey, clearApiKey, monthlyTokenBudget }),
        }),
      onSuccess: refresh,
    }),
    validateProvider: useMutation({
      mutationFn: (provider: AiProviderName) =>
        api<AiSettings>(`/api/v1/admin/ai/providers/${provider}/validate`, {
          method: 'POST',
        }),
      onSuccess: refresh,
    }),
  };
}

export function useAccessMutations() {
  const client = useQueryClient();
  const refreshUsers = (id?: string) => {
    void verifyAffectedQueries(client, [keys.usersRoot, ...(id ? [keys.user(id)] : [])]);
  };
  const refreshRoles = (id?: string) => {
    void verifyAffectedQueries(client, [keys.rolesRoot, ...(id ? [keys.role(id)] : [])]);
  };
  return {
    /**
     * Let this console user onto the handset as well.
     *
     * The mirror of `grantTechnicianConsoleAccess`. Refreshes the technician
     * roster too, because that is the list they have just joined.
     */
    grantTechnicianAccess: useMutation({
      mutationFn: (userId: string) =>
        api<{ id: string; email: string; granted: boolean }>(
          `/api/v1/admin/access/users/${userId}/technician-access`,
          { method: 'POST' },
        ),
      onSuccess: (_data, userId) => {
        refreshUsers(userId);
        void verifyAffectedQueries(client, [keys.techniciansRoot]);
      },
    }),
    /**
     * Name, sign-in email and phone (`AccountProfileService`).
     *
     * The same account may be on the Technicians page too, so both directories
     * are refreshed -- a rename there would otherwise wait for the cache.
     */
    updateUserProfile: useMutation({
      mutationFn: ({ id, ...input }: UpdateAccountProfileInput & { id: string }) =>
        api<AdminUserDetail>(`/api/v1/admin/access/users/${id}`, {
          method: 'PATCH',
          body: JSON.stringify(input),
        }),
      onSuccess: (data, variables) => {
        client.setQueryData(keys.user(variables.id), data);
        void verifyAffectedQueries(client, [
          keys.usersRoot,
          keys.techniciansRoot,
          keys.technician(variables.id),
        ]);
      },
    }),
    /**
     * Mail a console user a reset link -- the technician page's
     * `sendTechnicianPasswordReset`, from the user page. No cache to refresh:
     * the token lives in a mailbox, not on the record.
     */
    sendUserPasswordReset: useMutation({
      mutationFn: (userId: string) =>
        api<{ email: string; delivered: boolean }>(
          `/api/v1/admin/access/users/${userId}/password-reset`,
          { method: 'POST' },
        ),
    }),
    createUser: useMutation({
      mutationFn: (input: { email: string; displayName: string; roleIds: string[] }) =>
        api<CreatedUserAccount>('/api/v1/admin/access/users', {
          method: 'POST',
          body: JSON.stringify(input),
        }),
      onSuccess: (data) => {
        mergeAuthoritativeEntity(client, keys.all, data);
        refreshUsers(data.id);
      },
    }),
    updateUserStatus: useMutation({
      mutationFn: ({ id, isActive }: { id: string; isActive: boolean }) =>
        api<AdminUserDetail>(`/api/v1/admin/access/users/${id}/status`, {
          method: 'PATCH',
          body: JSON.stringify({ isActive }),
        }),
      onMutate: async (variables) => {
        await cancelAffectedQueries(client, [keys.usersRoot, keys.user(variables.id)]);
        const previous = snapshotEntity<AdminUserDetail>(client, keys.usersRoot, variables.id);
        const operationId = beginEntityOperation(variables.id, 'UPDATING', {
          isActive: variables.isActive,
        });
        patchEntityById(
          client,
          keys.all,
          variables.id,
          { isActive: variables.isActive },
          {
            state: 'UPDATING',
            operationId,
          },
        );
        return { operationId, previous };
      },
      onSuccess: (data, variables, context) => {
        if (!context || !completeEntityOperation(variables.id, context.operationId, data)) return;
        patchEntityInQueries(client, keys.all, data);
        refreshUsers(variables.id);
      },
      onError: (_error, variables, context) => {
        if (!context) return;
        failEntityOperation(variables.id, context.operationId);
        if (context.previous) patchEntityInQueries(client, keys.all, context.previous);
        else refreshUsers(variables.id);
      },
    }),
    setUserRoles: useMutation({
      mutationFn: ({ id, roleIds }: { id: string; roleIds: string[] }) =>
        api<AdminUserDetail>(`/api/v1/admin/access/users/${id}/roles`, {
          method: 'PUT',
          body: JSON.stringify({ roleIds }),
        }),
      onSuccess: (data, variables) => {
        mergeAuthoritativeEntity(client, keys.all, data);
        refreshUsers(variables.id);
      },
    }),
    createRole: useMutation({
      mutationFn: (input: { name: string; description?: string; permissions: string[] }) =>
        api<AdminRoleSummary>('/api/v1/admin/access/roles', {
          method: 'POST',
          body: JSON.stringify(input),
        }),
      onSuccess: (data) => {
        mergeAuthoritativeEntity(client, keys.all, data);
        refreshRoles(data.id);
      },
    }),
    updateRole: useMutation({
      mutationFn: ({
        id,
        ...input
      }: {
        id: string;
        name?: string;
        description?: string;
        permissions?: string[];
      }) =>
        api<AdminRoleSummary>(`/api/v1/admin/access/roles/${id}`, {
          method: 'PATCH',
          body: JSON.stringify(input),
        }),
      onSuccess: (data, variables) => {
        mergeAuthoritativeEntity(client, keys.all, data);
        refreshRoles(variables.id);
      },
    }),
    deleteRole: useMutation({
      mutationFn: (id: string) =>
        api<AdminDeleteResult>(`/api/v1/admin/access/roles/${id}`, { method: 'DELETE' }),
      onMutate: async (id) => {
        await cancelAffectedQueries(client, [keys.rolesRoot, keys.role(id)]);
        const operationId = beginEntityOperation(id, 'DELETING');
        removeEntityFromQueries(client, keys.rolesRoot, id);
        return { operationId };
      },
      onSuccess: (_data, id, context) => {
        if (context) completeEntityDeletion(id, context.operationId);
        refreshRoles();
      },
      onError: (_error, id, context) => {
        if (context) failEntityOperation(id, context.operationId);
        refreshRoles(id);
      },
    }),
    /**
     * Deleting a web user also frees any inspections assigned to them, so the
     * assignment and dashboard views are refreshed alongside the user list.
     */
    deleteUser: useMutation({
      mutationFn: (id: string) =>
        api<AccountDeletionResult>(`/api/v1/admin/access/users/${id}`, { method: 'DELETE' }),
      onMutate: async (id) => {
        await cancelAffectedQueries(client, [keys.usersRoot, keys.user(id)]);
        const operationId = beginEntityOperation(id, 'DELETING');
        removeEntityFromQueries(client, keys.usersRoot, id);
        return { operationId };
      },
      onSuccess: (_data, id, context) => {
        if (context) completeEntityDeletion(id, context.operationId);
        void verifyAffectedQueries(client, [
          keys.usersRoot,
          keys.rolesRoot,
          keys.assignmentsRoot,
          keys.inspectionsRoot,
          keys.dashboard,
        ]);
      },
      onError: (_error, id, context) => {
        if (context) failEntityOperation(id, context.operationId);
        void verifyAffectedQueries(client, [keys.usersRoot, keys.user(id)]);
      },
    }),
  };
}

/** The office's notes on one job. Each change shows on the job and on its history. */
export function useOfficeNoteMutations(inspectionId: string) {
  const client = useQueryClient();
  const refresh = () => {
    void verifyAffectedQueries(client, [
      keys.inspection(inspectionId),
      ['admin', 'inspection', inspectionId, 'audit'],
    ]);
  };
  const path = `/api/v1/admin/inspections/${inspectionId}/notes`;
  return {
    add: useMutation({
      mutationFn: (input: OfficeNoteInput) =>
        api<OfficeNote>(path, { method: 'POST', body: JSON.stringify(input) }),
      onSuccess: refresh,
    }),
    edit: useMutation({
      mutationFn: ({ id, ...input }: OfficeNoteInput & { id: string }) =>
        api<OfficeNote>(`${path}/${id}`, { method: 'PATCH', body: JSON.stringify(input) }),
      onSuccess: refresh,
    }),
    remove: useMutation({
      mutationFn: (id: string) => api<{ deleted: boolean }>(`${path}/${id}`, { method: 'DELETE' }),
      onSuccess: refresh,
    }),
  };
}

/** Where the browser sends a replacement video: a Cloudflare tus link. */
export interface OfficeVideoSession {
  videoId: string;
  streamUid: string | null;
  uploadUrl: string | null;
  uploaded: boolean;
  expiresAt: string | null;
}

export function useAdminMutations() {
  const client = useQueryClient();
  const refreshInspection = (id?: string) => {
    void verifyAffectedQueries(client, [
      keys.inspectionsRoot,
      keys.assignmentsRoot,
      keys.dashboard,
      ...(id ? [keys.inspection(id)] : []),
    ]);
  };
  // A workflow action (finalize / TBD / follow-up / merge) also changes the
  // audit trail and area list for the open inspection.
  const refreshWorkflow = (id: string) => {
    refreshInspection(id);
    void verifyAffectedQueries(client, [
      ['admin', 'inspection', id, 'audit'],
      keys.inspectionAreas(id),
    ]);
  };
  // A pet/charge action changes the pet review, charge list, and the report.
  const refreshCharges = (id: string) => {
    void verifyAffectedQueries(client, [
      keys.inspectionPets(id),
      keys.inspectionCharges(id),
      keys.chargeReport(id),
    ]);
  };
  const refreshFloorPlan = (propertyId: string) => {
    void verifyAffectedQueries(client, [
      keys.floorPlans(propertyId),
      keys.propertyAreas(propertyId),
    ]);
  };
  /**
   * Where a property is, or its circle, changed. The Group maker's list is only
   * marked old, so it is read when the maker is next opened: read again under
   * somebody grouping, it would renumber the map they are working on.
   */
  const refreshPropertyPlace = (propertyId: string) => {
    void client.invalidateQueries({ queryKey: keys.property(propertyId) });
    void client.invalidateQueries({ queryKey: keys.propertyLocations });
    void client.invalidateQueries({ queryKey: planningKeys.groupMakerProperties, refetchType: 'none' });
  };
  return {
    uploadFloorPlan: useMutation({
      mutationFn: ({
        propertyId,
        file,
        unitId,
      }: {
        propertyId: string;
        file: File;
        unitId?: string;
      }) => {
        const form = new FormData();
        form.set('file', file);
        if (unitId) form.set('unitId', unitId);
        return api<AdminFloorPlan>(`/api/v1/admin/properties/${propertyId}/floor-plans`, {
          method: 'POST',
          body: form,
        });
      },
      onSuccess: (data, variables) => {
        const current = client.getQueryData<AdminFloorPlan[]>(
          keys.floorPlans(variables.propertyId),
        );
        client.setQueryData(
          keys.floorPlans(variables.propertyId),
          current?.some((plan) => plan.id === data.id)
            ? current.map((plan) => (plan.id === data.id ? data : plan))
            : [data, ...(current ?? [])],
        );
        mergeAuthoritativeEntity(client, keys.all, data);
        refreshFloorPlan(variables.propertyId);
      },
    }),
    /**
     * Starts extraction and resolves as soon as the job exists. The model call
     * runs on the server outside the request — it routinely outlives the HTTP
     * socket timeout — so the caller polls `floorPlanExtractionJob` until the
     * job settles rather than waiting on this response.
     */
    extractFloorPlan: useMutation({
      mutationFn: (variables: { propertyId: string; floorPlanId: string }) =>
        api<AdminFloorPlanExtractionStarted>(
          `/api/v1/admin/floor-plans/${variables.floorPlanId}/extract`,
          { method: 'POST' },
        ),
    }),
    floorPlanExtractionJob: (floorPlanId: string, jobId: string, signal?: AbortSignal) =>
      api<AdminFloorPlanExtractionJob>(
        `/api/v1/admin/floor-plans/${floorPlanId}/extraction-jobs/${jobId}`,
        { signal },
      ),
    createPropertyArea: useMutation({
      mutationFn: ({
        propertyId,
        ...input
      }: {
        propertyId: string;
        floorName: string;
        name: string;
        inspectionOrder: number;
        isRequired: boolean;
        unitId?: string;
      }) =>
        api<AdminPropertyArea>(`/api/v1/admin/properties/${propertyId}/areas`, {
          method: 'POST',
          body: JSON.stringify(input),
        }),
      onMutate: async (variables) => {
        const queryKey = keys.propertyAreas(variables.propertyId);
        await cancelAffectedQueries(client, [queryKey]);
        const temporaryId = `client:area:${createOperationId('create-area')}`;
        const operationId = beginEntityOperation(temporaryId, 'CREATING');
        const optimistic = {
          id: temporaryId,
          propertyId: variables.propertyId,
          unitId: variables.unitId ?? null,
          unit: null,
          name: variables.name.trim(),
          inspectionOrder: variables.inspectionOrder,
          isRequired: variables.isRequired,
          status: 'DRAFT' as const,
          source: 'MANUAL',
          updatedAt: new Date().toISOString(),
          floor: {
            id: `client:floor:${variables.floorName.trim().toLowerCase()}`,
            name: variables.floorName.trim(),
            sortOrder: variables.inspectionOrder,
          },
          __sync: { state: 'CREATING' as const, operationId },
        };
        insertEntityIntoList(client, queryKey, optimistic);
        return { temporaryId, operationId };
      },
      onSuccess: (data, variables, context) => {
        if (context) {
          clearEntityOperation(context.temporaryId, context.operationId);
          replaceTemporaryEntity(
            client,
            keys.propertyAreas(variables.propertyId),
            context.temporaryId,
            data,
          );
        }
        const operationId = beginEntityOperation(data.id, 'CREATING', data);
        completeEntityOperation(data.id, operationId, data);
        patchEntityInQueries(client, keys.propertyAreas(variables.propertyId), data);
      },
      onError: (_error, variables, context) => {
        if (!context) return;
        failEntityOperation(context.temporaryId, context.operationId);
        removeEntityFromQueries(
          client,
          keys.propertyAreas(variables.propertyId),
          context.temporaryId,
        );
      },
      onSettled: (data, error, variables) => {
        if (!error && data)
          void verifyAffectedQueries(client, [
            keys.floorPlans(variables.propertyId),
            keys.propertyAreas(variables.propertyId),
          ]);
      },
    }),
    /**
     * How close a technician has to be for this property to count as visited.
     *
     * Invalidates the property rather than patching it: this is the number the
     * hours are computed from, and a card showing one radius while the server
     * held another would be worse than a moment's delay.
     *
     * With a latitude and longitude it is also where the property is, for every
     * map and the planner; both null goes back to where its address was found,
     * and leaving them out changes only the distances.
     */
    setPropertyGeofence: useMutation({
      mutationFn: ({
        propertyId,
        ...body
      }: {
        propertyId: string;
        enterRadiusMeters: number;
        exitRadiusMeters: number;
        latitude?: number | null;
        longitude?: number | null;
      }) =>
        api<{ enterRadiusMeters: number; exitRadiusMeters: number; geofenceMoved: boolean }>(
          `/api/v1/admin/properties/${propertyId}/geofence`,
          { method: 'PUT', body: JSON.stringify(body) },
        ),
      onSuccess: (_data, variables) => refreshPropertyPlace(variables.propertyId),
    }),

    /**
     * Where a technician stood becomes a property's location (2026-12-10): a
     * visit marked done at a stop, at a property with no location on file.
     * The server reads the stop's own position and reads that day again.
     */
    locatePropertyFromStop: useMutation({
      mutationFn: ({ propertyId, segmentId }: { propertyId: string; segmentId: string }) =>
        api<{ located: true; technicianId: string; day: string }>(
          `/api/v1/admin/properties/${propertyId}/location-from-stop`,
          { method: 'POST', body: JSON.stringify({ segmentId }) },
        ),
      onSuccess: (result, variables) => {
        refreshPropertyPlace(variables.propertyId);
        void client.invalidateQueries({ queryKey: keys.technicianTimeline(result.technicianId, result.day) });
      },
    }),

    /** Back to the default distances. A position the office gave stays. */
    clearPropertyGeofence: useMutation({
      mutationFn: ({ propertyId }: { propertyId: string }) =>
        api<{ enterRadiusMeters: number; exitRadiusMeters: number; geofenceMoved: boolean }>(
          `/api/v1/admin/properties/${propertyId}/geofence`,
          { method: 'DELETE' },
        ),
      onSuccess: (_data, variables) => refreshPropertyPlace(variables.propertyId),
    }),

    createFallbackPropertyArea: useMutation({
      mutationFn: ({ propertyId }: { propertyId: string }) =>
        api<AdminPropertyArea>(`/api/v1/admin/properties/${propertyId}/areas/fallback`, {
          method: 'POST',
        }),
      onSuccess: (data, variables) => {
        mergeAuthoritativeEntity(client, keys.all, data);
        const current =
          client.getQueryData<AdminPropertyArea[]>(keys.propertyAreas(variables.propertyId)) ?? [];
        if (!current.some((area) => area.id === data.id))
          client.setQueryData(keys.propertyAreas(variables.propertyId), [...current, data]);
        refreshFloorPlan(variables.propertyId);
      },
    }),
    updatePropertyArea: useMutation({
      mutationFn: (variables: {
        propertyId: string;
        areaId: string;
        floorName?: string;
        name?: string;
        inspectionOrder?: number;
        isRequired?: boolean;
        expectedUpdatedAt?: string;
      }) => {
        return api<AdminPropertyArea>(`/api/v1/admin/property-areas/${variables.areaId}`, {
          method: 'PATCH',
          /**
           * Listed field by field, so anything the editor sends that is not
           * named here is dropped in silence.
           *
           * `hasAirConditioning` was missing exactly that way, and the failure
           * had no symptom to follow: the form ticked, the request went out
           * without the field, the server answered 200 having changed nothing,
           * and the box was clear again on the next refetch. No console error,
           * no failed request — the one shape of bug this style of body
           * invites. That field is gone, the hazard is not.
           */
          body: JSON.stringify({
            floorName: variables.floorName,
            name: variables.name,
            inspectionOrder: variables.inspectionOrder,
            isRequired: variables.isRequired,
            expectedUpdatedAt: variables.expectedUpdatedAt,
          }),
        });
      },
      onMutate: async (variables) => {
        const queryKey = keys.propertyAreas(variables.propertyId);
        await cancelAffectedQueries(client, [queryKey]);
        const previous = client
          .getQueryData<AdminPropertyArea[]>(queryKey)
          ?.find((area) => area.id === variables.areaId);
        const patch = {
          ...(variables.floorName
            ? {
                floor: {
                  id: previous?.floor?.id ?? `client:floor:${variables.floorName}`,
                  name: variables.floorName,
                  sortOrder: previous?.floor?.sortOrder ?? variables.inspectionOrder ?? 1,
                },
              }
            : {}),
          ...(variables.name ? { name: variables.name } : {}),
          ...(variables.inspectionOrder ? { inspectionOrder: variables.inspectionOrder } : {}),
          // `=== undefined` rather than a truthy check like the ones above:
          // false is a meaningful value, and a truthy test would make unticking
          // the box invisible until the refetch landed.
          ...(variables.isRequired === undefined ? {} : { isRequired: variables.isRequired }),
        };
        const operationId = beginEntityOperation(variables.areaId, 'UPDATING', patch);
        patchEntityById(client, queryKey, variables.areaId, patch, {
          state: 'UPDATING',
          operationId,
        });
        return { operationId, previous };
      },
      onSuccess: (data, variables, context) => {
        if (!context || !completeEntityOperation(data.id, context.operationId, data)) return;
        patchEntityInQueries(client, keys.propertyAreas(variables.propertyId), data);
      },
      onError: (_error, variables, context) => {
        if (!context || !failEntityOperation(variables.areaId, context.operationId)) return;
        if (context.previous)
          patchEntityInQueries(client, keys.propertyAreas(variables.propertyId), context.previous);
      },
      onSettled: (data, error, variables) => {
        if (!error && data) refreshFloorPlan(variables.propertyId);
      },
    }),
    deletePropertyArea: useMutation({
      mutationFn: (variables: { propertyId: string; areaId: string }) =>
        api<AdminDeleteResult>(`/api/v1/admin/property-areas/${variables.areaId}`, {
          method: 'DELETE',
        }),
      onMutate: async (variables) => {
        const queryKey = keys.propertyAreas(variables.propertyId);
        await cancelAffectedQueries(client, [queryKey]);
        const previous = client
          .getQueryData<AdminPropertyArea[]>(queryKey)
          ?.find((area) => area.id === variables.areaId);
        const operationId = beginEntityOperation(variables.areaId, 'DELETING');
        removeEntityFromQueries(client, queryKey, variables.areaId);
        return { operationId, previous };
      },
      onSuccess: (data, _variables, context) => {
        if (context) completeEntityDeletion(data.id, context.operationId);
      },
      onError: (_error, variables, context) => {
        if (!context || !failEntityOperation(variables.areaId, context.operationId)) return;
        if (context.previous)
          insertEntityIntoList(client, keys.propertyAreas(variables.propertyId), context.previous);
      },
      onSettled: (data, error, variables) => {
        if (!error && data) refreshFloorPlan(variables.propertyId);
      },
    }),
    // Re-runs extraction to fill in coordinates for areas that have none. Adds
    // marker data only — never changes names, ordering, or approval status.
    retryMissingMarkers: useMutation({
      mutationFn: (variables: { propertyId: string; floorPlanId: string }) =>
        api<{ updated: number; unmatched: number }>(
          `/api/v1/admin/floor-plans/${variables.floorPlanId}/retry-missing-markers`,
          { method: 'POST' },
        ),
      onSuccess: (_data, variables) => refreshFloorPlan(variables.propertyId),
    }),
    // Marker placement/adjustment. Never changes area approval status; reuses the
    // floor-plan invalidator (floor-plans + property-areas only).
    updateAreaMarker: useMutation({
      mutationFn: (variables: {
        propertyId: string;
        areaId: string;
        x: number;
        y: number;
        pageNumber?: number;
        expectedUpdatedAt?: string;
      }) =>
        api<AdminPropertyArea>(`/api/v1/admin/property-areas/${variables.areaId}/marker`, {
          method: 'PATCH',
          body: JSON.stringify({
            x: variables.x,
            y: variables.y,
            ...(variables.pageNumber ? { pageNumber: variables.pageNumber } : {}),
            expectedUpdatedAt: variables.expectedUpdatedAt,
          }),
        }),
      onMutate: async (variables) => {
        const queryKey = keys.propertyAreas(variables.propertyId);
        await cancelAffectedQueries(client, [queryKey]);
        const previous = client
          .getQueryData<AdminPropertyArea[]>(queryKey)
          ?.find((area) => area.id === variables.areaId);
        const marker = {
          available: true as const,
          x: variables.x,
          y: variables.y,
          source: previous?.marker ? 'ADMIN_ADJUSTED' : 'ADMIN_PLACED',
          confidence: null,
          updatedAt: new Date().toISOString(),
        };
        const operationId = beginEntityOperation(variables.areaId, 'UPDATING', { marker });
        patchEntityById(
          client,
          queryKey,
          variables.areaId,
          { marker },
          {
            state: 'UPDATING',
            operationId,
          },
        );
        return { operationId, previous };
      },
      onSuccess: (data, variables, context) => {
        if (!context || !completeEntityOperation(data.id, context.operationId, data)) return;
        patchEntityInQueries(client, keys.propertyAreas(variables.propertyId), data);
      },
      onError: (_error, variables, context) => {
        if (!context || !failEntityOperation(variables.areaId, context.operationId)) return;
        if (context.previous)
          patchEntityInQueries(client, keys.propertyAreas(variables.propertyId), context.previous);
      },
      onSettled: (data, error, variables) => {
        if (!error && data) refreshFloorPlan(variables.propertyId);
      },
    }),
    deletePropertyAreas: useMutation({
      mutationFn: ({ propertyId, areaIds }: { propertyId: string; areaIds: string[] }) =>
        api<AdminBulkDeleteResult>(`/api/v1/admin/properties/${propertyId}/areas/delete`, {
          method: 'POST',
          body: JSON.stringify({ areaIds }),
        }),
      onMutate: async (variables) => {
        const queryKey = keys.propertyAreas(variables.propertyId);
        await cancelAffectedQueries(client, [queryKey]);
        const current = client.getQueryData<AdminPropertyArea[]>(queryKey) ?? [];
        const previous = current.filter((area) => variables.areaIds.includes(area.id));
        const operations = new Map(
          variables.areaIds.map((id) => [id, beginEntityOperation(id, 'DELETING')]),
        );
        for (const id of variables.areaIds) removeEntityFromQueries(client, queryKey, id);
        return { operations, previous };
      },
      onSuccess: (data, _variables, context) => {
        if (!context) return;
        for (const id of data.ids) {
          const operationId = context.operations.get(id);
          if (operationId) completeEntityDeletion(id, operationId);
        }
      },
      onError: (_error, variables, context) => {
        if (!context) return;
        for (const [id, operationId] of context.operations) {
          if (!failEntityOperation(id, operationId)) continue;
          const previous = context.previous.find((area) => area.id === id);
          if (previous)
            insertEntityIntoList(client, keys.propertyAreas(variables.propertyId), previous);
        }
      },
      onSettled: (data, error, variables) => {
        if (!error && data) refreshFloorPlan(variables.propertyId);
      },
    }),
    approvePropertyAreas: useMutation({
      mutationFn: ({ propertyId, areaIds }: { propertyId: string; areaIds: string[] }) =>
        api<AdminPropertyArea[]>(`/api/v1/admin/properties/${propertyId}/areas/approve`, {
          method: 'POST',
          body: JSON.stringify({ areaIds }),
        }),
      onMutate: async (variables) => {
        const queryKey = keys.propertyAreas(variables.propertyId);
        await cancelAffectedQueries(client, [queryKey]);
        const previous = client.getQueryData<AdminPropertyArea[]>(queryKey) ?? [];
        const operations = new Map<string, string>();
        for (const id of variables.areaIds) {
          const operationId = beginEntityOperation(id, 'PROCESSING');
          operations.set(id, operationId);
          patchEntityById(client, queryKey, id, {}, { state: 'PROCESSING', operationId });
        }
        return { operations, previous };
      },
      onSuccess: (data, variables, context) => {
        client.setQueryData(keys.propertyAreas(variables.propertyId), data);
        if (!context) return;
        for (const area of data) {
          const operationId = context.operations.get(area.id);
          if (operationId) completeEntityOperation(area.id, operationId, area);
        }
      },
      onError: (_error, variables, context) => {
        if (!context) return;
        for (const [id, operationId] of context.operations) failEntityOperation(id, operationId);
        client.setQueryData(keys.propertyAreas(variables.propertyId), context.previous);
      },
      onSettled: (data, error, variables) => {
        if (!error && data) refreshFloorPlan(variables.propertyId);
      },
    }),
    rejectPropertyArea: useMutation({
      mutationFn: (variables: { propertyId: string; areaId: string; reason?: string }) =>
        api<AdminPropertyArea>(`/api/v1/admin/property-areas/${variables.areaId}/reject`, {
          method: 'POST',
          body: JSON.stringify({ reason: variables.reason }),
        }),
      onSuccess: (data, variables) => {
        mergeAuthoritativeEntity(client, keys.all, data);
        refreshFloorPlan(variables.propertyId);
      },
    }),
    archivePropertyArea: useMutation({
      mutationFn: (variables: { propertyId: string; areaId: string }) =>
        api<AdminPropertyArea>(`/api/v1/admin/property-areas/${variables.areaId}/archive`, {
          method: 'POST',
        }),
      onSuccess: (data, variables) => {
        mergeAuthoritativeEntity(client, keys.all, data);
        refreshFloorPlan(variables.propertyId);
      },
    }),
    /**
     * A property to demonstrate the app with, instead of somebody's real home.
     *
     * No body: the fixture is fixed on the server, so there is nothing for the
     * console to get wrong and nothing to keep in step with it.
     *
     * The list is invalidated rather than patched. The server sorts properties
     * by name and pages them twenty at a time, so where a new one belongs is
     * the server's answer, not one this can compute — inserting it into the open
     * page would put it at a position it does not hold, and it would move on the
     * next fetch.
     */
    createDemoProperty: useMutation({
      mutationFn: () =>
        api<AdminProperty>('/api/v1/admin/properties/demo', { method: 'POST' }),
      onSuccess: () => {
        void verifyAffectedQueries(client, [keys.propertiesRoot, keys.dashboard]);
      },
    }),
    /**
     * Removes a demo property, and whatever was demonstrated at it.
     *
     * The inspections list is invalidated as well, because deleting a demo
     * property that was walked deletes its inspections too — leaving that list
     * showing rows whose records are gone.
     *
     * The detail query is removed rather than invalidated. Invalidating would
     * refetch a property that no longer exists and put a 404 in the cache; the
     * reader is on their way back to the list, and there is nothing to refresh.
     */
    deleteDemoProperty: useMutation({
      mutationFn: (propertyId: string) =>
        api<DeletedDemoProperty>(`/api/v1/admin/properties/${propertyId}/demo`, {
          method: 'DELETE',
        }),
      onSuccess: (_data, propertyId) => {
        client.removeQueries({ queryKey: keys.property(propertyId) });
        void verifyAffectedQueries(client, [
          keys.propertiesRoot,
          keys.inspectionsRoot,
          keys.assignmentsRoot,
          keys.dashboard,
        ]);
      },
    }),
    createTechnician: useMutation({
      mutationFn: (input: { email: string; displayName: string }) =>
        api<CreatedTechnicianAccount>('/api/v1/admin/technicians', {
          method: 'POST',
          body: JSON.stringify(input),
        }),
      onSuccess: (data) => {
        mergeAuthoritativeEntity(client, keys.all, data);
        void verifyAffectedQueries(client, [keys.techniciansRoot, keys.dashboard]);
      },
    }),
    /**
     * Mail a technician a reset link.
     *
     * No cache invalidation, deliberately: this changes nothing that is
     * displayed. The token lives in a mailbox, not in the technician record,
     * so refetching the roster afterwards would only make the button look like
     * it did more than it did.
     */
    sendTechnicianPasswordReset: useMutation({
      mutationFn: (technicianId: string) =>
        api<{ email: string; delivered: boolean }>(
          `/api/v1/admin/technicians/${technicianId}/password-reset`,
          { method: 'POST' },
        ),
    }),
    /**
     * Let this technician into the console as well.
     *
     * One account, a second membership -- `UserProfile.email` is unique, so the
     * same person cannot hold two rows. Invalidates the user directory rather
     * than the technician roster: nothing about them as a technician changed,
     * but they now appear on a list they were invisible to. Their own page is
     * refreshed for its "Open user page" link.
     */
    grantTechnicianConsoleAccess: useMutation({
      mutationFn: (technicianId: string) =>
        api<{ id: string; email: string; granted: boolean }>(
          `/api/v1/admin/technicians/${technicianId}/console-access`,
          { method: 'POST' },
        ),
      onSuccess: (_data, technicianId) => {
        void verifyAffectedQueries(client, [keys.usersRoot, keys.technician(technicianId)]);
      },
    }),
    /**
     * Send a report up to be read.
     *
     * Resolves as soon as the file has landed, not when the reading is done —
     * the answer is a job id, and `useInspectionImportJob` follows it from
     * there. The upload is the only part of this the page can lose by closing.
     */
    startInspectionImport: useMutation({
      mutationFn: ({
        inspectionId,
        file,
        onProgress,
      }: {
        inspectionId: string;
        file: File;
        /** Fraction transferred, 0 to 1. A report is tens of megabytes and one
         * recent upload took 165 seconds, so a caller that cannot show movement
         * is indistinguishable from a hang. */
        onProgress?: (fraction: number) => void;
      }) => {
        const form = new FormData();
        form.set('file', file);
        return apiUpload<{ jobId: string; status: string }>(
          `/api/v1/admin/inspections/${inspectionId}/inspection-imports`,
          form,
          { onProgress },
        );
      },
      // The dialog is about to minimize into the dock, so the dock has to know
      // there is something to show before the flight lands on an empty corner.
      onSuccess: () => void client.invalidateQueries({ queryKey: keys.runningImports }),
    }),

    /** Write the read report in, once somebody has looked at what it found. */
    /**
     * Ask for the read report to be written in.
     *
     * Resolves as soon as the work has *started*, not when it has finished:
     * writing 376 photographs takes minutes and the server's socket timeout is
     * thirty seconds. The job carries the outcome, and the same poll that
     * followed the reading follows the writing.
     */
    commitInspectionImport: useMutation({
      mutationFn: ({ jobId, mode }: { jobId: string; mode?: 'REPLACE' | 'ADD' }) =>
        api<{ jobId: string; committing: boolean }>(
          `/api/v1/admin/inspection-imports/${jobId}/commit`,
          { method: 'POST', body: JSON.stringify(mode ? { mode } : {}) },
        ),
      onSuccess: () => {
        // The inspection that was empty now has areas, photographs and
        // condition against every item the report graded.
        void verifyAffectedQueries(client, [keys.all, keys.dashboard]);
        // And the dock stops showing it as awaiting review, since it no longer
        // is — the write has been asked for.
        void client.invalidateQueries({ queryKey: keys.runningImports });
      },
    }),

    createInspection: useMutation({
      mutationFn: (input: object) =>
        api<AdminInspection>('/api/v1/admin/inspections', {
          method: 'POST',
          body: JSON.stringify(input),
        }),
      onSuccess: (data) => {
        mergeAuthoritativeEntity(client, keys.all, data);
        client.setQueryData(keys.inspection(data.id), data);
        refreshInspection(data.id);
      },
    }),
    /** The visit's title and Details, edited in the console and pushed to Jobber. */
    /** The job's report in a tab; see `ReportShareService.openReport`. */
    openReport: useMutation({
      mutationFn: ({ id, needsReview }: { id: string; needsReview?: boolean }) =>
        api<{ sharePath: string }>(
          `/api/v1/admin/inspections/${id}/report-preview${needsReview ? '?variant=NEEDS_REVIEW' : ''}`,
          { method: 'POST' },
        ),
    }),
    updateJobberVisit: useMutation({
      mutationFn: ({ id, ...input }: { id: string; title?: string; details: string }) =>
        api<AdminInspection>(`/api/v1/admin/inspections/${id}/jobber-visit`, {
          method: 'PATCH',
          body: JSON.stringify(input),
        }),
      onSuccess: (data, variables) => {
        mergeAuthoritativeEntity(client, keys.all, data);
        client.setQueryData(keys.inspection(variables.id), data);
        refreshInspection(variables.id);
      },
    }),
    updateInspection: useMutation({
      mutationFn: ({
        id,
        ...input
      }: {
        id: string;
        scheduledAt?: string;
        priority?: string;
        internalNotes?: string;
        status?: string;
        cancellationReason?: string;
        nextInspectionAlert?: string;
        maintenanceComments?: string;
        generalComments?: string;
      }) =>
        api<AdminInspection>(`/api/v1/admin/inspections/${id}`, {
          method: 'PATCH',
          body: JSON.stringify(input),
        }),
      onSuccess: (data, variables) => {
        mergeAuthoritativeEntity(client, keys.all, data);
        client.setQueryData(keys.inspection(variables.id), data);
        refreshInspection(variables.id);
        // A cancelled or moved visit leaves the map's day at once, not at its next poll (2026-10-07).
        if (variables.status === 'CANCELLED' || variables.scheduledAt) {
          void client.invalidateQueries({ queryKey: ['map-assignments'] });
          void client.invalidateQueries({ queryKey: ['technician-route'] });
          void client.invalidateQueries({ queryKey: ['technician-timeline'] });
        }
      },
    }),
    /**
     * Close an inspection the technician never submitted.
     *
     * Distinct from finalizing: this does not freeze the evidence, because the
     * work happened somewhere else and nobody here has reviewed anything. The
     * ordinary review and finalize path stays open afterwards.
     */
    completeInspection: useMutation({
      mutationFn: ({ id, reason }: { id: string; reason: string }) =>
        api<AdminInspection>(`/api/v1/admin/inspections/${id}/complete`, {
          method: 'POST',
          body: JSON.stringify({ reason }),
        }),
      onSuccess: (data, variables) => {
        mergeAuthoritativeEntity(client, keys.all, data);
        client.setQueryData(keys.inspection(variables.id), data);
        refreshWorkflow(variables.id);
      },
    }),
    finalizeInspection: useMutation({
      mutationFn: ({ id, overrideReason }: { id: string; overrideReason?: string }) =>
        api<AdminInspection>(`/api/v1/admin/inspections/${id}/finalize`, {
          method: 'POST',
          body: JSON.stringify(overrideReason ? { overrideReason } : {}),
        }),
      onSuccess: (data, variables) => {
        mergeAuthoritativeEntity(client, keys.all, data);
        client.setQueryData(keys.inspection(variables.id), data);
        refreshWorkflow(variables.id);
      },
    }),
    markInspectionTbd: useMutation({
      mutationFn: ({ id, reason }: { id: string; reason?: string }) =>
        api<AdminInspection>(`/api/v1/admin/inspections/${id}/mark-tbd`, {
          method: 'POST',
          body: JSON.stringify(reason ? { reason } : {}),
        }),
      onSuccess: (data, variables) => {
        mergeAuthoritativeEntity(client, keys.all, data);
        client.setQueryData(keys.inspection(variables.id), data);
        refreshWorkflow(variables.id);
      },
    }),
    requireInspectionFollowUp: useMutation({
      mutationFn: ({
        id,
        ...input
      }: {
        id: string;
        dueAt?: string;
        tasks?: string;
        reason?: string;
      }) =>
        api<AdminInspection>(`/api/v1/admin/inspections/${id}/require-follow-up`, {
          method: 'POST',
          body: JSON.stringify(input),
        }),
      onSuccess: (data, variables) => {
        mergeAuthoritativeEntity(client, keys.all, data);
        client.setQueryData(keys.inspection(variables.id), data);
        refreshWorkflow(variables.id);
      },
    }),
    markInspectionUnderReview: useMutation({
      mutationFn: ({ id, reason }: { id: string; reason?: string }) =>
        api<AdminInspection>(`/api/v1/admin/inspections/${id}/under-review`, {
          method: 'POST',
          body: JSON.stringify(reason ? { reason } : {}),
        }),
      onSuccess: (data, variables) => {
        mergeAuthoritativeEntity(client, keys.all, data);
        client.setQueryData(keys.inspection(variables.id), data);
        refreshWorkflow(variables.id);
      },
    }),
    // Reason is required here, unlike the other transitions: this one can undo
    // a finalization, so the audit trail has to say why every time.
    /**
     * Permanently erase an inspection and every piece of evidence on it.
     *
     * Gated server-side on `inspections:delete`. No optimistic removal here,
     * unlike `deleteTechnician`: the caller navigates away from a page that is
     * about the deleted record, and pulling the row out from under the render
     * that is still mounted only invites a flash of "not found" on the way out.
     */
    deleteInspection: useMutation({
      mutationFn: (id: string) =>
        api<{
          deleted: boolean;
          areas: number;
          recordings: number;
          photos: number;
          findings: number;
          unlinkedInspections: number;
          orphanedStorageObjects: number;
        }>(`/api/v1/admin/inspections/${id}`, { method: 'DELETE' }),
      onSuccess: (_data, id) => {
        client.removeQueries({ queryKey: keys.inspection(id) });
        void verifyAffectedQueries(client, [
          keys.inspectionsRoot,
          keys.assignmentsRoot,
          keys.dashboard,
        ]);
      },
    }),
    /**
     * Delete several inspections in one request.
     *
     * The response reports per-id outcomes rather than a single boolean: each
     * inspection is erased in its own transaction server-side, so a batch can
     * genuinely half-succeed and the caller has to be able to say which ones.
     */
    deleteInspections: useMutation({
      mutationFn: (inspectionIds: string[]) =>
        api<{
          requested: number;
          deleted: string[];
          failed: { id: string; message: string }[];
          orphanedStorageObjects: number;
        }>('/api/v1/admin/inspections/delete', {
          method: 'POST',
          body: JSON.stringify({ inspectionIds }),
        }),
      onSuccess: (data) => {
        for (const id of data.deleted) client.removeQueries({ queryKey: keys.inspection(id) });
        void verifyAffectedQueries(client, [
          keys.inspectionsRoot,
          keys.assignmentsRoot,
          keys.dashboard,
        ]);
      },
    }),
    reopenInspection: useMutation({
      mutationFn: ({ id, reason }: { id: string; reason: string }) =>
        api<AdminInspection>(`/api/v1/admin/inspections/${id}/reopen`, {
          method: 'POST',
          body: JSON.stringify({ reason }),
        }),
      onSuccess: (data, variables) => {
        mergeAuthoritativeEntity(client, keys.all, data);
        client.setQueryData(keys.inspection(variables.id), data);
        refreshWorkflow(variables.id);
      },
    }),
    /**
     * Ask the technician for more evidence, in one area or several at once.
     *
     * The inspection is left as it stands -- asking no longer sends it back
     * (2026-12-12) -- so the request list is all there is to refresh. The
     * workflow is refreshed too, for the history's new line.
     */
    createEvidenceRequest: useMutation({
      mutationFn: ({
        id,
        ...input
      }: {
        id: string;
        /** One request is made per area; they are written together or not at all. */
        inspectionAreaIds: string[];
        checklistItemIds?: string[];
        note: string;
      }) =>
        api<AdminEvidenceRequest[]>(`/api/v1/admin/inspections/${id}/evidence-requests`, {
          method: 'POST',
          body: JSON.stringify(input),
        }),
      onSuccess: (_data, variables) => {
        refreshWorkflow(variables.id);
        void client.invalidateQueries({ queryKey: keys.evidenceRequests(variables.id) });
      },
    }),
    /**
     * The office adds one photograph to an area itself. One file a call, under
     * the caller's key, so a retry is the same photograph. No provider is
     * called beyond storing the file.
     */
    uploadOfficePhoto: useMutation({
      mutationFn: ({
        id,
        areaId,
        file,
        idempotencyKey,
        checklistItemId,
        label,
      }: {
        id: string;
        areaId: string;
        file: File;
        idempotencyKey: string;
        checklistItemId?: string;
        label?: string;
      }) => {
        const form = new FormData();
        form.append('idempotencyKey', idempotencyKey);
        if (checklistItemId) form.append('checklistItemId', checklistItemId);
        if (label) form.append('label', label);
        // Last, after the fields the server reads beside it.
        form.append('file', file);
        return api<{ id: string }>(`/api/v1/admin/inspections/${id}/areas/${areaId}/photos`, {
          method: 'POST',
          body: form,
        });
      },
      onSuccess: (_data, variables) => {
        refreshWorkflow(variables.id);
        void client.invalidateQueries({ queryKey: keys.areaEvidence(variables.id, variables.areaId) });
        void client.invalidateQueries({ queryKey: keys.areaEvidenceSummary(variables.id) });
      },
    }),
    /**
     * The title and date the report prints, corrected by the office with a
     * reason (2026-12-15). Only the report changes: the visit and Jobber keep theirs.
     */
    updateReportDetails: useMutation({
      mutationFn: ({
        id,
        ...input
      }: {
        id: string;
        reportTitle?: string | null;
        reportDate?: string | null;
        /** A move-in made a move-out or the other way round, with the title (2026-12-16). */
        inspectionType?: 'MOVE_IN' | 'MOVE_OUT';
        reason: string;
      }) =>
        api<{ reportTitle: string | null; reportDate: string | null; inspectionType: string }>(
          `/api/v1/admin/inspections/${id}/report-details`,
          { method: 'PATCH', body: JSON.stringify(input) },
        ),
      onSuccess: (_data, variables) => refreshWorkflow(variables.id),
    }),
    /**
     * The office takes a photograph off an inspection, saying why. The file is
     * kept; the area's evidence and the history are what change.
     */
    removePhoto: useMutation({
      mutationFn: ({ id, photoId, reason }: { id: string; areaId?: string; photoId: string; reason: string }) =>
        api<{ removed: boolean }>(`/api/v1/admin/inspections/${id}/photos/${photoId}/remove`, {
          method: 'POST',
          body: JSON.stringify({ reason }),
        }),
      onSuccess: (_data, variables) => {
        refreshWorkflow(variables.id);
        if (variables.areaId)
          void client.invalidateQueries({ queryKey: keys.areaEvidence(variables.id, variables.areaId) });
        void client.invalidateQueries({ queryKey: keys.areaEvidenceSummary(variables.id) });
      },
    }),
    /** The same, with the photograph that takes its place. */
    replacePhoto: useMutation({
      mutationFn: ({
        id,
        photoId,
        reason,
        file,
        idempotencyKey,
      }: {
        id: string;
        /** The area it is in, when the area's evidence is on screen to refresh. */
        areaId?: string;
        photoId: string;
        reason: string;
        file: File;
        idempotencyKey: string;
      }) => {
        const form = new FormData();
        form.append('reason', reason);
        form.append('idempotencyKey', idempotencyKey);
        form.append('file', file);
        return api<{ id: string }>(`/api/v1/admin/inspections/${id}/photos/${photoId}/replace`, {
          method: 'POST',
          body: form,
        });
      },
      onSuccess: (_data, variables) => {
        refreshWorkflow(variables.id);
        if (variables.areaId)
          void client.invalidateQueries({ queryKey: keys.areaEvidence(variables.id, variables.areaId) });
        void client.invalidateQueries({ queryKey: keys.areaEvidenceSummary(variables.id) });
      },
    }),
    /**
     * Takes a room's video off the job, with the reason (2026-12-15). The video
     * and its AI history are kept; the report and the console leave it out.
     */
    removeVideo: useMutation({
      mutationFn: ({ id, videoId, reason }: { id: string; areaId: string; videoId: string; reason: string }) =>
        api<{ removed: boolean; findingsRejected: number; stillsRemoved: number }>(
          `/api/v1/admin/inspections/${id}/videos/${videoId}/remove`,
          { method: 'POST', body: JSON.stringify({ reason }) },
        ),
      onSuccess: (_data, variables) => {
        refreshWorkflow(variables.id);
        void client.invalidateQueries({ queryKey: keys.areaEvidence(variables.id, variables.areaId) });
        void client.invalidateQueries({ queryKey: keys.areaEvidenceSummary(variables.id) });
      },
    }),
    /** A Cloudflare upload link for a video going in another's place; the browser sends the file. */
    replaceVideoSession: useMutation({
      mutationFn: ({
        id,
        videoId,
        ...body
      }: {
        id: string;
        videoId: string;
        reason: string;
        filename: string;
        mimeType: string;
        fileSize: number;
        durationSeconds: number;
        idempotencyKey: string;
      }) =>
        api<OfficeVideoSession>(`/api/v1/admin/inspections/${id}/videos/${videoId}/replace-session`, {
          method: 'POST',
          body: JSON.stringify(body),
        }),
    }),
    cancelEvidenceRequest: useMutation({
      mutationFn: ({ requestId }: { requestId: string; inspectionId: string }) =>
        api<AdminEvidenceRequest>(`/api/v1/admin/evidence-requests/${requestId}`, {
          method: 'DELETE',
        }),
      onSuccess: (_data, variables) => {
        void client.invalidateQueries({
          queryKey: keys.evidenceRequests(variables.inspectionId),
        });
      },
    }),
    /**
     * Cut a still from a recording and file it as report evidence.
     *
     * Invalidates the area bundle rather than patching it: the new photograph
     * lands in a group the client does not compute, and re-reading is cheaper
     * than reproducing that grouping here.
     */
    /**
     * A finding the AI missed, written by the reviewer who saw it at a moment
     * of one of the area's recordings. Approved as it is written.
     */
    addFinding: useMutation({
      mutationFn: ({
        inspectionId,
        areaId,
        ...input
      }: FindingEditInput & {
        inspectionId: string;
        areaId: string;
        recordingId: string;
        atSeconds?: number;
      }) =>
        api<{ id: string; inspectionId: string; reviewStatus: string; title: string }>(
          `/api/v1/admin/inspections/${inspectionId}/areas/${areaId}/findings`,
          {
            method: 'POST',
            body: JSON.stringify({
              recordingId: input.recordingId,
              atSeconds: input.atSeconds,
              title: input.title,
              description: input.description,
              severity: input.severity,
              findingType: input.findingType,
              category: input.category,
              note: input.note,
            }),
          },
        ),
      onSuccess: (_data, variables) => {
        void verifyAffectedQueries(client, [
          keys.areaEvidence(variables.inspectionId, variables.areaId),
          keys.areaEvidenceSummary(variables.inspectionId),
          ['admin', 'inspection', variables.inspectionId, 'findings'],
          ['admin', 'inspection', variables.inspectionId, 'audit'],
        ]);
      },
    }),
    captureSnapshot: useMutation({
      mutationFn: ({
        mediaId,
        ...body
      }: {
        mediaId: string;
        inspectionId: string;
        areaId: string;
        atMs: number;
        checklistItemId?: string;
        /** The finding the still shows; it is filed under it. */
        findingId?: string;
      }) =>
        api<{ id: string; atMs: number; reused: boolean }>(
          `/api/v1/inspection-videos/${mediaId}/snapshot`,
          {
            method: 'POST',
            body: JSON.stringify({
              atMs: body.atMs,
              checklistItemId: body.checklistItemId,
              findingId: body.findingId,
            }),
          },
        ),
      onSuccess: (_data, variables) => {
        void client.invalidateQueries({
          queryKey: keys.areaEvidence(variables.inspectionId, variables.areaId),
        });
      },
    }),
    /**
     * File the AI's suggested frame as the finding's photograph, or set it
     * aside. Either changes what the area shows, and an accepted frame is a
     * new photograph in a group the client does not compute, so the area is
     * read again rather than patched.
     */
    decideFrameSuggestion: useMutation({
      mutationFn: ({
        suggestionId,
        decision,
      }: {
        suggestionId: string;
        decision: 'accept' | 'dismiss';
        inspectionId: string;
        areaId: string;
      }) =>
        api<{ id: string; status: string; photoId: string | null }>(
          `/api/v1/admin/frame-suggestions/${suggestionId}/${decision}`,
          { method: 'POST' },
        ),
      onSuccess: (_data, variables) => {
        void verifyAffectedQueries(client, [
          keys.areaEvidence(variables.inspectionId, variables.areaId),
          ['admin', 'inspection', variables.inspectionId, 'audit'],
        ]);
      },
    }),
    /**
     * Run the AI analysis of one recording again.
     *
     * The server answers at once and works for a few minutes. Re-reading the
     * area picks up the recording's RUNNING state, and `useAreaEvidence` polls
     * from there until the new findings are in.
     */
    reanalyzeRecording: useMutation({
      mutationFn: ({ mediaId }: { mediaId: string; inspectionId: string; areaId: string }) =>
        api<{ queued: boolean }>(`/api/v1/inspection-videos/${mediaId}/reanalyze`, {
          method: 'POST',
        }),
      onSuccess: (_data, variables) => {
        void client.invalidateQueries({
          queryKey: keys.areaEvidence(variables.inspectionId, variables.areaId),
        });
      },
    }),
    /**
     * A short-lived link that saves one recording as an MP4.
     *
     * Asked again while Cloudflare is still making the file; see
     * `RecordingDownloadButton`. Never cached: the link expires in minutes.
     */
    downloadRecording: useMutation({
      mutationFn: ({ mediaId }: { mediaId: string }) =>
        api<RecordingDownload>(`/api/v1/inspection-videos/${mediaId}/download`, {
          method: 'POST',
        }),
    }),
    /**
     * Adds approved property areas to an inspection already under way.
     *
     * `refreshWorkflow` covers the console's own views. The technician's handset
     * is told by the backend over the realtime socket rather than from here — a
     * client that has just made a change is the one client guaranteed to be
     * looking, and the person who needs to know is somewhere else entirely.
     */
    addInspectionAreas: useMutation({
      mutationFn: ({ id, propertyAreaIds }: { id: string; propertyAreaIds: string[] }) =>
        api<AdminInspection>(`/api/v1/admin/inspections/${id}/areas`, {
          method: 'POST',
          body: JSON.stringify({ propertyAreaIds }),
        }),
      onSuccess: (_data, variables) => {
        refreshWorkflow(variables.id);
      },
    }),
    mergeInspectionAreas: useMutation({
      mutationFn: ({
        id,
        ...input
      }: {
        id: string;
        sourceAreaId: string;
        targetAreaId: string;
        reason?: string;
      }) =>
        api<MergeInspectionAreasResult>(`/api/v1/admin/inspections/${id}/merge-areas`, {
          method: 'POST',
          body: JSON.stringify(input),
        }),
      onSuccess: (_data, variables) => {
        refreshWorkflow(variables.id);
        void verifyAffectedQueries(client, [
          keys.inspectionMedia(variables.id),
          keys.inspectionPhotos(variables.id),
          ['admin', 'inspection', variables.id, 'findings'],
        ]);
      },
    }),
    upsertChargeRule: useMutation({
      mutationFn: (input: { amount: number; code?: string; isActive?: boolean }) =>
        api<AdminChargeRule>('/api/v1/admin/charge-rules', {
          method: 'POST',
          body: JSON.stringify(input),
        }),
      onSuccess: (data) => {
        mergeAuthoritativeEntity(client, keys.all, data);
        void verifyAffectedQueries(client, [keys.chargeRules]);
      },
    }),
    generatePetCandidates: useMutation({
      mutationFn: ({ id }: { id: string }) =>
        api<AdminInspectionPets>(`/api/v1/admin/inspections/${id}/pets/generate`, {
          method: 'POST',
        }),
      onSuccess: (data, variables) => {
        client.setQueryData(keys.inspectionPets(variables.id), data);
        refreshCharges(variables.id);
      },
    }),
    reviewPetCandidate: useMutation({
      mutationFn: ({
        candidateId,
        ...input
      }: {
        inspectionId: string;
        candidateId: string;
        reviewStatus: string;
        authorizationStatus?: string;
        note?: string;
      }) =>
        api<AdminInspectionPets>(`/api/v1/admin/pet-candidates/${candidateId}/review`, {
          method: 'POST',
          body: JSON.stringify(input),
        }),
      onSuccess: (data, variables) => {
        client.setQueryData(keys.inspectionPets(variables.inspectionId), data);
        refreshCharges(variables.inspectionId);
      },
    }),
    generateCharges: useMutation({
      mutationFn: ({ id }: { id: string }) =>
        api<AdminCharge[]>(`/api/v1/admin/inspections/${id}/charges/generate`, { method: 'POST' }),
      onSuccess: (data, variables) => {
        client.setQueryData(keys.inspectionCharges(variables.id), data);
        refreshCharges(variables.id);
      },
    }),
    createCharge: useMutation({
      mutationFn: ({
        id,
        ...input
      }: {
        id: string;
        description: string;
        unitAmount: number;
        chargeCode?: string;
        propertyAreaId?: string;
        findingId?: string;
        quantity?: number;
        reason?: string;
      }) =>
        api<AdminCharge>(`/api/v1/admin/inspections/${id}/charges`, {
          method: 'POST',
          body: JSON.stringify(input),
        }),
      onSuccess: (data, variables) => {
        mergeAuthoritativeEntity(client, keys.all, data);
        refreshCharges(variables.id);
      },
    }),
    reviewCharge: useMutation({
      mutationFn: ({
        chargeId,
        ...input
      }: {
        inspectionId: string;
        chargeId: string;
        decision: 'APPROVE' | 'REJECT' | 'ADJUST' | 'WAIVE';
        approvedAmount?: number;
        reason?: string;
      }) =>
        api<AdminCharge>(`/api/v1/admin/charges/${chargeId}/review`, {
          method: 'POST',
          body: JSON.stringify(input),
        }),
      onSuccess: (data, variables) => {
        mergeAuthoritativeEntity(client, keys.all, data);
        refreshCharges(variables.inspectionId);
      },
    }),
    createReportShare: useMutation({
      mutationFn: ({
        inspectionId,
        recipientEmail,
        kind = 'INSPECTION',
      }: {
        inspectionId: string;
        recipientEmail?: string;
        kind?: ReportShareKind;
      }) =>
        api<AdminReportShare>(`/api/v1/admin/inspections/${inspectionId}/report-shares`, {
          method: 'POST',
          body: JSON.stringify({ kind, ...(recipientEmail ? { recipientEmail } : {}) }),
        }),
      onSuccess: (data, variables) => {
        mergeAuthoritativeEntity(client, keys.all, data);
        void verifyAffectedQueries(client, [
          keys.reportShares(variables.inspectionId),
          ['admin', 'inspection', variables.inspectionId, 'audit'],
        ]);
      },
    }),
    revokeReportShare: useMutation({
      mutationFn: ({ id }: { id: string; inspectionId: string }) =>
        api<AdminReportShare>(`/api/v1/admin/report-shares/${id}`, { method: 'DELETE' }),
      onSuccess: (data, variables) => {
        mergeAuthoritativeEntity(client, keys.all, data);
        void verifyAffectedQueries(client, [
          keys.reportShares(variables.inspectionId),
          ['admin', 'inspection', variables.inspectionId, 'audit'],
        ]);
      },
    }),
    approveFinding: useMutation({
      mutationFn: ({ id, reason }: { id: string; inspectionId: string; reason?: string }) =>
        api<AdminInspectionFinding>(`/api/v1/admin/findings/${id}/approve`, {
          method: 'POST',
          body: JSON.stringify({ reason }),
        }),
      onSuccess: (data, variables) => {
        mergeAuthoritativeEntity(client, keys.all, data);
        void verifyAffectedQueries(client, [
          ['admin', 'inspection', variables.inspectionId, 'findings'],
          ['admin', 'inspection', variables.inspectionId, 'audit'],
          // Counts and the derived area review status both move with a
          // decision; the prefix covers the summary and every cached area.
          keys.areaEvidenceSummary(variables.inspectionId),
        ]);
      },
    }),
    rejectFinding: useMutation({
      mutationFn: ({
        id,
        reason,
        reasonCode,
      }: {
        id: string;
        inspectionId: string;
        reason?: string;
        reasonCode?: FindingRejectReason;
      }) =>
        api<AdminInspectionFinding>(`/api/v1/admin/findings/${id}/reject`, {
          method: 'POST',
          body: JSON.stringify({ reason, reasonCode }),
        }),
      onSuccess: (data, variables) => {
        mergeAuthoritativeEntity(client, keys.all, data);
        void verifyAffectedQueries(client, [
          ['admin', 'inspection', variables.inspectionId, 'findings'],
          ['admin', 'inspection', variables.inspectionId, 'audit'],
          // Counts and the derived area review status both move with a
          // decision; the prefix covers the summary and every cached area.
          keys.areaEvidenceSummary(variables.inspectionId),
        ]);
      },
    }),
    /**
     * Correct a finding and approve it in one step. The correction is kept
     * beside the approval, which the AI is later shown as a lesson.
     */
    editFinding: useMutation({
      mutationFn: ({
        id,
        ...input
      }: FindingEditInput & { id: string; inspectionId: string }) =>
        api<AdminInspectionFinding>(`/api/v1/admin/findings/${id}/edit`, {
          method: 'POST',
          body: JSON.stringify({
            title: input.title,
            description: input.description,
            severity: input.severity,
            findingType: input.findingType,
            category: input.category,
            note: input.note,
          }),
        }),
      onSuccess: (data, variables) => {
        mergeAuthoritativeEntity(client, keys.all, data);
        void verifyAffectedQueries(client, [
          ['admin', 'inspection', variables.inspectionId, 'findings'],
          ['admin', 'inspection', variables.inspectionId, 'audit'],
          keys.areaEvidenceSummary(variables.inspectionId),
        ]);
      },
    }),
    assign: useMutation({
      mutationFn: ({
        id,
        ...input
      }: {
        id: string;
        technicianId: string;
        reason?: string;
        idempotencyKey?: string;
      }) =>
        api<AdminAssignment>(`/api/v1/admin/inspections/${id}/assign`, {
          method: 'POST',
          body: JSON.stringify(input),
        }),
      onSuccess: (data, variables) => {
        mergeAuthoritativeEntity(client, keys.all, data);
        refreshInspection(variables.id);
      },
    }),
    reassign: useMutation({
      mutationFn: ({
        id,
        ...input
      }: {
        id: string;
        technicianId: string;
        reason?: string;
        idempotencyKey?: string;
      }) =>
        api<AdminAssignment>(`/api/v1/admin/inspections/${id}/reassign`, {
          method: 'POST',
          body: JSON.stringify(input),
        }),
      onSuccess: (data, variables) => {
        mergeAuthoritativeEntity(client, keys.all, data);
        refreshInspection(variables.id);
      },
    }),
    /**
     * Who did a finished visit, corrected. Not a reassignment: nobody is sent
     * or told; the record changes, and Jobber's visit with it.
     */
    changeDoneTechnician: useMutation({
      mutationFn: ({ id, ...input }: { id: string; technicianId: string; reason: string }) =>
        api<AdminAssignment>(`/api/v1/admin/inspections/${id}/done-technician`, {
          method: 'POST',
          body: JSON.stringify(input),
        }),
      onSuccess: (data, variables) => {
        mergeAuthoritativeEntity(client, keys.all, data);
        refreshInspection(variables.id);
        void verifyAffectedQueries(client, [['admin', 'inspection', variables.id, 'audit']]);
      },
    }),
    unassign: useMutation({
      mutationFn: ({ id, reason }: { id: string; reason: string }) =>
        api<AdminAssignment>(`/api/v1/admin/inspections/${id}/unassign`, {
          method: 'POST',
          body: JSON.stringify({ reason }),
        }),
      onSuccess: (data, variables) => {
        mergeAuthoritativeEntity(client, keys.all, data);
        refreshInspection(variables.id);
      },
    }),
    /**
     * Deleting a technician releases their assignments, so every view that
     * shows who is covering what has to be re-read — the assignment board and
     * the dashboard queue as much as the technician list.
     */
    deleteTechnician: useMutation({
      mutationFn: (id: string) =>
        api<AccountDeletionResult>(`/api/v1/admin/technicians/${id}`, { method: 'DELETE' }),
      onMutate: async (id) => {
        await cancelAffectedQueries(client, [keys.techniciansRoot, keys.technician(id)]);
        const operationId = beginEntityOperation(id, 'DELETING');
        removeEntityFromQueries(client, keys.techniciansRoot, id);
        return { operationId };
      },
      onSuccess: (_data, id, context) => {
        if (context) completeEntityDeletion(id, context.operationId);
        void verifyAffectedQueries(client, [
          keys.techniciansRoot,
          keys.assignmentsRoot,
          keys.inspectionsRoot,
          keys.dashboard,
        ]);
      },
      onError: (_error, id, context) => {
        if (context) failEntityOperation(id, context.operationId);
        void verifyAffectedQueries(client, [keys.techniciansRoot, keys.technician(id)]);
      },
    }),
    /**
     * Name, sign-in email and phone, from the technician page. The mirror of
     * `updateUserProfile`: one account, so both directories are refreshed.
     */
    updateTechnicianProfile: useMutation({
      mutationFn: ({ id, ...input }: UpdateAccountProfileInput & { id: string }) =>
        api<AdminTechnician>(`/api/v1/admin/technicians/${id}`, {
          method: 'PATCH',
          body: JSON.stringify(input),
        }),
      onSuccess: (data, variables) => {
        client.setQueryData(keys.technician(variables.id), data);
        void verifyAffectedQueries(client, [
          keys.techniciansRoot,
          keys.usersRoot,
          keys.user(variables.id),
        ]);
      },
    }),
    updateTechnician: useMutation({
      mutationFn: ({ id, isActive }: { id: string; isActive: boolean }) =>
        api<AdminTechnician>(`/api/v1/admin/technicians/${id}/status`, {
          method: 'PATCH',
          body: JSON.stringify({ isActive }),
        }),
      onMutate: async (variables) => {
        await cancelAffectedQueries(client, [keys.techniciansRoot, keys.technician(variables.id)]);
        const previous = snapshotEntity<AdminTechnician>(
          client,
          keys.techniciansRoot,
          variables.id,
        );
        const operationId = beginEntityOperation(variables.id, 'UPDATING', {
          isActive: variables.isActive,
        });
        patchEntityById(
          client,
          keys.all,
          variables.id,
          { isActive: variables.isActive },
          {
            state: 'UPDATING',
            operationId,
          },
        );
        return { operationId, previous };
      },
      onSuccess: (data, variables, context) => {
        if (!context || !completeEntityOperation(variables.id, context.operationId, data)) return;
        patchEntityInQueries(client, keys.all, data);
        void verifyAffectedQueries(client, [
          keys.techniciansRoot,
          keys.technician(variables.id),
          keys.dashboard,
        ]);
      },
      onError: (_error, variables, context) => {
        if (context) failEntityOperation(variables.id, context.operationId);
        if (context?.previous) patchEntityInQueries(client, keys.all, context.previous);
        else
          void verifyAffectedQueries(client, [keys.techniciansRoot, keys.technician(variables.id)]);
      },
    }),
    sync: useMutation({
      // Every entity, derived from the shared catalog list rather than a local
      // literal: a hardcoded ['portfolios','buildings'] here previously meant
      // units and leases never synced, while the button still promised the
      // complete catalog.
      mutationFn: (mode: 'initial' | 'incremental' | 'reconcile') =>
        api(
          `/api/v1/admin/integrations/propertyware/${mode === 'reconcile' ? 'reconcile' : `sync/${mode}`}`,
          {
            method: 'POST',
            body: JSON.stringify({ entities: allPropertywareEntities() }),
          },
        ),
      onSuccess: () => {
        void verifyAffectedQueries(client, [
          keys.propertyware,
          keys.portfoliosRoot,
          keys.syncRuns,
          keys.dashboard,
        ]);
      },
    }),
  };
}

/**
 * The API's own description, for the IT tools reference.
 *
 * Held for the session rather than refetched: the document is a few hundred
 * kilobytes and only changes when the backend is redeployed, at which point the
 * page has been reloaded anyway. `retry: false` because the two realistic
 * failures — the caller lacks `system:manage`, or the deployment cannot build
 * the document — are both answers, not blips, and retrying them three times only
 * delays saying so.
 */
export const useOpenApiDocument = () =>
  useQuery({
    queryKey: keys.openApiDocument,
    queryFn: ({ signal }) => api<ApiDocument>('/api/v1/admin/system/openapi', { signal }),
    staleTime: Infinity,
    gcTime: Infinity,
    retry: false,
  });

export const useApiClients = (query: { page: number; pageSize: number; search: string }) =>
  useQuery({
    queryKey: keys.apiClients(query),
    queryFn: ({ signal }) =>
      api<{ data: ApiClientSummary[]; page: number; pageSize: number; total: number }>(
        `/api/v1/admin/api-clients?${new URLSearchParams({
          page: String(query.page),
          pageSize: String(query.pageSize),
          ...(query.search ? { search: query.search } : {}),
        }).toString()}`,
        { signal },
      ),
    placeholderData: keepPreviousData,
  });

export interface ApiClientInput {
  name: string;
  description?: string;
  environment: 'LIVE' | 'TEST';
  permissions: string[];
  rateLimitPerMinute: number;
  requireSignature: boolean;
  allowedIps: string[];
}

/**
 * Registration and key lifecycle.
 *
 * Deliberately plain invalidation rather than the optimistic entity machinery
 * the inspection lists use. That machinery exists to keep a list someone edits
 * dozens of times a minute from flickering; a credential is issued once and
 * revoked once, and showing a key as revoked a moment before the server agrees
 * is the one place optimism is actively wrong.
 */
export function useApiClientMutations() {
  const client = useQueryClient();
  const refresh = () => client.invalidateQueries({ queryKey: keys.apiClientsRoot });
  return {
    createClient: useMutation({
      mutationFn: (input: ApiClientInput) =>
        api<ApiClientSummary>('/api/v1/admin/api-clients', {
          method: 'POST',
          body: JSON.stringify(input),
        }),
      onSuccess: refresh,
    }),
    updateClient: useMutation({
      mutationFn: ({
        id,
        ...input
      }: Partial<ApiClientInput> & { id: string; isActive?: boolean }) =>
        api<ApiClientSummary>(`/api/v1/admin/api-clients/${id}`, {
          method: 'PATCH',
          body: JSON.stringify(input),
        }),
      onSuccess: refresh,
    }),
    revokeClient: useMutation({
      mutationFn: (id: string) =>
        api<ApiClientRevocation>(`/api/v1/admin/api-clients/${id}`, { method: 'DELETE' }),
      onSuccess: refresh,
    }),
    issueKey: useMutation({
      mutationFn: ({ id, label, expiresAt }: { id: string; label?: string; expiresAt?: string }) =>
        api<IssuedApiKey>(`/api/v1/admin/api-clients/${id}/keys`, {
          method: 'POST',
          body: JSON.stringify({ label, expiresAt }),
        }),
      onSuccess: refresh,
    }),
    revokeKey: useMutation({
      mutationFn: ({ id, keyId }: { id: string; keyId: string }) =>
        api(`/api/v1/admin/api-clients/${id}/keys/${keyId}`, { method: 'DELETE' }),
      onSuccess: refresh,
    }),
  };
}

/**
 * Errors reported by the handset and by this console.
 *
 * Not scoped to an organization: a report raised before anybody signed in has
 * none, and those are the ones the log exists for. Gated on `system:manage`
 * server-side, like the rest of IT tools.
 */
export type ClientErrorReport = {
  id: string;
  source: 'MOBILE' | 'CONSOLE';
  message: string;
  stack: string | null;
  context: string | null;
  fatal: boolean;
  platform: string | null;
  appVersion: string | null;
  buildId: string | null;
  apiBaseUrl: string | null;
  installId: string;
  authUserId: string | null;
  occurredAt: string;
  receivedAt: string;
};

export type ClientErrorPage = { items: ClientErrorReport[]; nextCursor: string | null };

export type ClientErrorSummary = {
  total: number;
  lastDay: number;
  fatalLastDay: number;
  mobileLastDay: number;
  consoleLastDay: number;
};

export const useClientErrors = (
  query: Record<string, string | number | boolean | undefined>,
) =>
  useQuery({
    queryKey: keys.clientErrors(query),
    queryFn: ({ signal }) =>
      api<ClientErrorPage>(`/api/v1/client-errors${queryString(query)}`, { signal }),
    placeholderData: keepPreviousData,
    // The page is read while something is actively going wrong, so it follows
    // along rather than waiting to be reloaded by hand.
    refetchInterval: 30_000,
  });

export const useClientErrorSummary = () =>
  useQuery({
    queryKey: keys.clientErrorSummary,
    queryFn: ({ signal }) => api<ClientErrorSummary>('/api/v1/client-errors/summary', { signal }),
    refetchInterval: 30_000,
  });

/**
 * A tenancy as the office s Propertyware report describes it.
 *
 * Distinct from a lease: this comes from the report the office maintains, and
 * is the only source carrying benefit-package enrolment and a building address.
 */
export type AdminTenant = {
  id: string;
  leaseName: string;
  sourceStatus: string | null;
  startDate: string | null;
  endDate: string | null;
  tbpEnrollment: string | null;
  zone: string | null;
  managementPlan: string | null;
  hvacPlan: string | null;
  hvacFilterSizes: string[];
  lastFilterDelivery: string | null;
  lastOccupiedInspection: string | null;
  addressLine1: string | null;
  city: string | null;
  state: string | null;
  postalCode: string | null;
  building: { id: string; name: string; addressLine1: string | null } | null;
};

export const useTenants = (query: Record<string, string | number | boolean | undefined>) =>
  useQuery({
    queryKey: keys.tenants(query),
    queryFn: ({ signal }) =>
      api<Page<AdminTenant>>(`/api/v1/admin/tenants${queryString(query)}`, { signal }),
    placeholderData: keepPreviousData,
  });
