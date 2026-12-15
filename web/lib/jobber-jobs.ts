'use client';

import type {
  JobberClientDetails,
  JobberJobDetails,
  JobberJobList,
  JobberJobStanding,
  JobberPropertyClient,
} from '@texasrenters/shared';
import { keepPreviousData, useQuery } from '@tanstack/react-query';

import { api, queryString } from './api';

/**
 * Jobber's jobs as pages of this app (2026-12-02). Read-only.
 *
 * Requests: the list is one read of this app's own database a page or a
 * search, and calls nothing else. A job's page is one request to this app,
 * which reads Jobber at most once in five minutes for that job; the browser
 * keeps it as long, and neither is polled.
 */

const JOBBER = '/api/v1/admin/integrations/jobber';

/** The job's page here. Jobber's id can hold a slash, so it rides as a query value. */
export const jobberJobHref = (jobberJobId: string) => `/jobs/jobber?id=${encodeURIComponent(jobberJobId)}`;

/** The client's page here (2026-12-04), laid out as Jobber's. The id rides as a query value, as a job's does. */
export const jobberClientHref = (jobberClientId: string) => `/jobs/jobber/client?id=${encodeURIComponent(jobberClientId)}`;

/**
 * One client's page: one request to this app an open, which reads Jobber at
 * most once in five minutes for that client. Kept as long here; not polled.
 */
/**
 * The Jobber clients linked to one property here, for its own page
 * (2026-12-16). One request when the property's Jobs & billing tab is opened;
 * the server reads this app's links only. Kept five minutes; not polled.
 */
export const usePropertyJobberClients = (propertyId: string) =>
  useQuery({
    queryKey: ['admin', 'jobber', 'property-clients', propertyId] as const,
    queryFn: ({ signal }) =>
      api<JobberPropertyClient[]>(`${JOBBER}/clients/for-property/${encodeURIComponent(propertyId)}`, { signal }),
    enabled: Boolean(propertyId),
    staleTime: 5 * 60_000,
    refetchOnWindowFocus: false,
    retry: false,
  });

export const useJobberClient = (jobberClientId: string) =>
  useQuery({
    queryKey: ['admin', 'jobber', 'client', jobberClientId] as const,
    queryFn: ({ signal }) =>
      api<JobberClientDetails>(`${JOBBER}/clients/details${queryString({ id: jobberClientId })}`, { signal }),
    enabled: Boolean(jobberClientId),
    staleTime: 5 * 60_000,
    refetchOnWindowFocus: false,
    retry: false,
  });

/** An invoice's standing in the words of Jobber's Billing table. */
export function invoiceStanding(invoice: { status: string; dueOn: string | null; balance: number }, today: string) {
  if (invoice.status === 'PAID') return { label: 'Paid', variant: 'success' as const };
  if (invoice.status === 'DRAFT') return { label: 'Draft', variant: 'secondary' as const };
  if (invoice.status === 'VOIDED') return { label: 'Voided', variant: 'secondary' as const };
  if (invoice.status === 'BAD_DEBT') return { label: 'Bad debt', variant: 'destructive' as const };
  if (invoice.dueOn && invoice.dueOn < today && invoice.balance > 0) return { label: 'Past due', variant: 'destructive' as const };
  return { label: 'Awaiting payment', variant: 'warning' as const };
}

/** "0h 14m", as Jobber's Labor table writes a length of time. */
export function laborDuration(seconds: number | null): string {
  if (seconds === null) return '—';
  const minutes = Math.round(seconds / 60);
  return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, '0')}m`;
}

export const useJobberJobs = (search: string, page: number) =>
  useQuery({
    queryKey: ['admin', 'jobber', 'jobs', search, page] as const,
    queryFn: ({ signal }) => api<JobberJobList>(`${JOBBER}/jobs${queryString({ search, page })}`, { signal }),
    placeholderData: keepPreviousData,
    staleTime: 60_000,
    refetchOnWindowFocus: false,
  });

export const useJobberJob = (jobberJobId: string) =>
  useQuery({
    queryKey: ['admin', 'jobber', 'job', jobberJobId] as const,
    queryFn: ({ signal }) => api<JobberJobDetails>(`${JOBBER}/jobs/details${queryString({ id: jobberJobId })}`, { signal }),
    enabled: Boolean(jobberJobId),
    staleTime: 5 * 60_000,
    refetchOnWindowFocus: false,
    retry: false,
  });

export const STANDING_BADGE: Record<JobberJobStanding, 'destructive' | 'info' | 'secondary' | 'success' | 'warning'> = {
  LATE: 'destructive',
  TODAY: 'info',
  UPCOMING: 'secondary',
  COMPLETED: 'success',
  UNSCHEDULED: 'warning',
};

/** Jobber's words for a job's type. */
export function jobTypeLabel(jobType: string | null): string {
  if (jobType === 'ONE_OFF') return 'One-off job';
  if (jobType === 'RECURRING') return 'Recurring job';
  return jobType ? jobType.replaceAll('_', ' ').toLowerCase() : '—';
}
