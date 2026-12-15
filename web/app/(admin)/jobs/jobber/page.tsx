'use client';

import { useSearchParams } from 'next/navigation';
import { Suspense } from 'react';

import { JobView } from '@/components/jobs/jobber-job-view';
import { ErrorState, PageSkeleton } from '@/components/states';
import { useJobberJob } from '@/lib/jobber-jobs';

/**
 * One Jobber job, laid out as Jobber's own job page (the office, 2026-12-02,
 * with that page beside the Schedule: "can we also make like this"): its
 * title and where it stands, the property, the job's facts, Product / Service,
 * Labor, Expenses, Scheduled visits, and the total and the notes at the side.
 *
 * And the rest of it (2026-12-04: "make sure the notes are there, like
 * complete copy, and full job details the same as jobber"): each note with who
 * wrote it and its pictures, the time tracked, the expenses, what the job cost
 * and brought in, and its invoices. The client's name opens the client's page.
 *
 * Read-only: everything here is Jobber's, read when the page opens -- but the
 * invoices, which are this app's own copy of them. A part Jobber could not be
 * read for says so and points to Jobber, instead of showing an empty box that
 * reads as "none". One request to this app an open; nothing is polled.
 */
export default function JobberJobPage() {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <JobberJob />
    </Suspense>
  );
}

function JobberJob() {
  const id = useSearchParams().get('id') ?? '';
  const job = useJobberJob(id);
  if (!id) return <ErrorState error={new Error('No job was named. Choose one from Jobs.')} />;
  if (job.isLoading) return <PageSkeleton />;
  if (job.isError || !job.data) return <ErrorState error={job.error} retry={() => void job.refetch()} />;
  return <JobView job={job.data} />;
}
