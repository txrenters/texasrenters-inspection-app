'use client';

import type {
  JobInspectionType,
  JobberLineItemCatalog,
  ScheduleAppJobCreate,
  ScheduleAppJobResult,
  ScheduleJobberJobCreate,
  ScheduleJobberJobResult,
  ScheduleJobberRequestCreate,
  ScheduleJobberRequestResult,
  ScheduleJobTitleParts,
} from '@texasrenters/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { api } from './api';

/**
 * A job made in Jobber from the Schedule's small window (2026-12-02).
 *
 * Requests: Jobber's Add Line Item list is read once when the Job form opens
 * and kept ten minutes -- the server reads Jobber at most that often too --
 * and Save is one request a press. Jobber's API is not a billed provider.
 */

const JOBBER = '/api/v1/admin/integrations/jobber';

export const useJobberLineItems = () =>
  useQuery({
    queryKey: ['admin', 'jobber', 'line-items'] as const,
    queryFn: ({ signal }) => api<JobberLineItemCatalog>(`${JOBBER}/day/line-items`, { signal }),
    staleTime: 10 * 60_000,
    refetchOnWindowFocus: false,
    retry: false,
  });

/**
 * The street and zone an inspection's title is written from (2026-12-29).
 * Asked only once a kind of inspection is chosen, once an address, and kept
 * ten minutes: a zone does not change while a form is open. This app's own
 * tables; no provider is asked.
 */
export const useJobTitleParts = (propertyId: string, enabled: boolean) =>
  useQuery({
    queryKey: ['admin', 'property', propertyId, 'job-title-parts'] as const,
    queryFn: ({ signal }) => api<ScheduleJobTitleParts>(`/api/v1/admin/properties/${propertyId}/job-title-parts`, { signal }),
    enabled: Boolean(propertyId) && enabled,
    staleTime: 10 * 60_000,
    refetchOnWindowFocus: false,
  });

export const useCreateJobberJob = () => {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (job: ScheduleJobberJobCreate) =>
      api<ScheduleJobberJobResult>(`${JOBBER}/day/jobs`, { method: 'POST', body: JSON.stringify(job) }),
    // The visit is read back by the server before it answers: the day has it now, and the Inspections list a new row when it is one.
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ['admin', 'jobber', 'day'] });
      void client.invalidateQueries({ queryKey: ['admin', 'inspections'] });
    },
  });
};

/**
 * The same window's job with "Send to Jobber" off (2026-12-16): a maintenance
 * job kept in this app. One request a press of Save, to this app only; the
 * server asks nothing of Jobber, a map provider or an AI.
 */
export const useCreateAppJob = () => {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (job: ScheduleAppJobCreate) =>
      api<ScheduleAppJobResult>('/api/v1/admin/schedule/jobs', { method: 'POST', body: JSON.stringify(job) }),
    // The day draws this app's own visits too, and the Inspections list has a new row.
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ['admin', 'jobber', 'day'] });
      void client.invalidateQueries({ queryKey: ['admin', 'inspections'] });
    },
  });
};

/**
 * A request made in Jobber from the same window (2026-12-02): one request a
 * press of Save. Nothing on the Schedule changes -- it does not draw
 * assessments -- so nothing is read again afterwards.
 */
export const useCreateJobberRequest = () =>
  useMutation({
    mutationFn: (request: ScheduleJobberRequestCreate) =>
      api<ScheduleJobberRequestResult>(`${JOBBER}/day/requests`, { method: 'POST', body: JSON.stringify(request) }),
  });

/** A price as Jobber's list shows it: "$39.99". Nothing for a line with no price. */
export function priceLabel(unitPrice: number | null): string {
  return unitPrice === null ? '' : `$${unitPrice.toFixed(2)}`;
}

const LINE_TYPES: Array<[RegExp, JobInspectionType]> = [
  [/move[\s-]?in/i, 'MOVE_IN'],
  [/move[\s-]?out/i, 'MOVE_OUT'],
  [/\bbtm\b|back[\s-]to[\s-]market/i, 'BACK_TO_MARKET'],
  [/occupied/i, 'OCCUPIED'],
  [/hvac/i, 'HVAC'],
  [/roof/i, 'ROOF'],
];

/**
 * The inspections of this app that Jobber's line items name, for More Options:
 * "Move In Inspection" ticks Move-in in the New job window. A line that names
 * none -- "Winterize House" -- ticks nothing.
 */
export function inspectionTypesOfLines(names: readonly string[]): JobInspectionType[] {
  const found = new Set<JobInspectionType>();
  for (const name of names) for (const [pattern, type] of LINE_TYPES) if (pattern.test(name)) found.add(type);
  return [...found];
}
