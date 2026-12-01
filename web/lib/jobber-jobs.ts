'use client';

import type { JobberJobDetails, JobberJobList, JobberJobStanding } from '@texasrenters/shared';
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
