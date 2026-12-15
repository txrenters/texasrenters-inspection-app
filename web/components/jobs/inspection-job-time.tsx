'use client';

import type { JobberJobDetails } from '@texasrenters/shared';
import type { ReactNode } from 'react';

import { JobLabor } from '@/components/jobs/job-labor';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { useJobCosts } from '@/lib/job-cost-queries';
import { useJobberJob } from '@/lib/jobber-jobs';

/** A link to the job in Jobber, in the words given; nothing when Jobber gave no link. */
export const jobberLink = (job: Pick<JobberJobDetails, 'url'> | undefined) => (words: string) =>
  job?.url ? (
    <a className="text-primary font-medium underline underline-offset-2" href={job.url} rel="noreferrer" target="_blank">
      {words}
    </a>
  ) : null;

/**
 * What became of reading the job from Jobber, for a part of an inspection's
 * page that shows some of it: a line while it is read, and the reason when it
 * could not be (the day's ceiling, a job the sync has not seen). The job's own
 * page and this share one read and one five-minute copy, so opening both
 * asks Jobber once.
 */
export function JobberRead({
  read,
  children,
}: {
  read: ReturnType<typeof useJobberJob>;
  children: (job: JobberJobDetails) => ReactNode;
}) {
  if (read.isLoading)
    return (
      <div aria-label="Reading from Jobber" className="grid gap-2" role="status">
        <Skeleton className="h-4 w-3/4" />
        <Skeleton className="h-4 w-1/2" />
      </div>
    );
  if (read.isError || !read.data)
    return (
      <p className="text-muted-foreground text-sm" role="status">
        {read.error?.message ?? 'The job could not be read from Jobber.'}{' '}
        <Button className="h-auto p-0 text-sm" onClick={() => void read.refetch()} variant="link">
          Try again
        </Button>
      </p>
    );
  return <>{children(read.data)}</>;
}

/**
 * The job's timesheet in an inspection's side panel (the office, 2026-12-15:
 * "add the timesheet directly on the about this inspection side drawer"): the
 * time tracked to its Jobber job, and the time added here, with the same Add
 * time the job's page has. It is the job's, all of its visits, as Jobber keeps
 * it; the title says which job.
 */
export function InspectionJobTime({ jobberJobId, jobNumber }: { jobberJobId: string; jobNumber?: string | null }) {
  const read = useJobberJob(jobberJobId);
  const costs = useJobCosts(jobberJobId);
  return (
    <Card aria-labelledby="job-time-title">
      <CardHeader>
        <CardTitle id="job-time-title" variant="label">
          {jobNumber ? `Timesheet · job #${jobNumber}` : 'Timesheet'}
        </CardTitle>
      </CardHeader>
      <CardContent className="text-sm">
        <JobberRead read={read}>{(job) => <JobLabor costs={costs} inJobber={jobberLink(job)} job={job} />}</JobberRead>
      </CardContent>
    </Card>
  );
}
