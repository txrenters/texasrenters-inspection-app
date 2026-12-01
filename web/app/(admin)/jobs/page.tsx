'use client';

import { JOBBER_JOB_STANDING_LABEL } from '@texasrenters/shared';
import { BriefcaseIcon } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';

import { PageHeader } from '@/components/page-header';
import { EmptyState, ErrorState, PageSkeleton } from '@/components/states';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { formatDay } from '@/lib/format';
import { STANDING_BADGE, jobberJobHref, useJobberJobs } from '@/lib/jobber-jobs';

/**
 * Jobber's Jobs, as a page of this app (the office, 2026-12-02: "also add a
 * job page"). The jobs the sync has a visit of, latest first, with a search by
 * title, job number, client or address.
 *
 * Read-only, and from this app's own database: a search or a page is one
 * request here and nothing to Jobber. A job opens its own page.
 */
export default function JobsPage() {
  const [text, setText] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  // The list is asked again once typing stops, not at every letter.
  useEffect(() => {
    const timer = setTimeout(() => {
      setSearch(text.trim());
      setPage(1);
    }, 300);
    return () => clearTimeout(timer);
  }, [text]);

  const jobs = useJobberJobs(search, page);
  const list = jobs.data;
  const pages = list ? Math.max(1, Math.ceil(list.total / list.pageSize)) : 1;

  return (
    <div className="space-y-4">
      <PageHeader
        description="The jobs Jobber has a visit for in the days the sync reads. Open one for its line items, visits and notes."
        title="Jobs"
      />
      <Input
        aria-label="Search jobs"
        className="max-w-sm"
        onChange={(event) => setText(event.target.value)}
        placeholder="Title, job number, client or address"
        type="search"
        value={text}
      />
      {jobs.isLoading ? (
        <PageSkeleton cards={1} />
      ) : jobs.isError ? (
        <ErrorState error={jobs.error} retry={() => void jobs.refetch()} />
      ) : !list?.items.length ? (
        <EmptyState
          description={search ? 'Nothing matches that search.' : 'The sync has not read a visit from Jobber yet.'}
          icon={BriefcaseIcon}
          title="No jobs"
        />
      ) : (
        <>
          <div className="bg-card overflow-x-auto rounded-xl border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Job</TableHead>
                  <TableHead>Client and address</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Visits</TableHead>
                  <TableHead>Schedule</TableHead>
                  <TableHead>Team</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {list.items.map((job) => (
                  <TableRow key={job.jobberJobId}>
                    <TableCell className="max-w-72">
                      <Link className="text-primary font-medium underline-offset-2 hover:underline" href={jobberJobHref(job.jobberJobId)}>
                        {job.number ? `#${job.number}` : 'Job'}
                      </Link>
                      <p className="text-muted-foreground truncate">{job.title ?? 'No title'}</p>
                    </TableCell>
                    <TableCell className="max-w-64">
                      <p className="truncate">{job.client ?? '—'}</p>
                      <p className="text-muted-foreground truncate">{job.address ?? '—'}</p>
                    </TableCell>
                    <TableCell>
                      <Badge variant={STANDING_BADGE[job.standing]}>{JOBBER_JOB_STANDING_LABEL[job.standing]}</Badge>
                    </TableCell>
                    <TableCell className="tabular-nums">
                      {job.visitsCompleted} of {job.visits} done
                    </TableCell>
                    <TableCell className="whitespace-nowrap">
                      {job.firstDate
                        ? job.firstDate === job.lastDate
                          ? formatDay(job.firstDate)
                          : `${formatDay(job.firstDate)} – ${formatDay(job.lastDate)}`
                        : 'No day yet'}
                    </TableCell>
                    <TableCell className="max-w-56 truncate">{job.team.length ? job.team.join(', ') : 'Unassigned'}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          <div className="text-muted-foreground flex items-center justify-between gap-3 text-sm">
            <p role="status">
              {list.total} {list.total === 1 ? 'job' : 'jobs'} · page {list.page} of {pages}
            </p>
            <div className="flex gap-2">
              <Button disabled={list.page <= 1} onClick={() => setPage(list.page - 1)} size="sm" type="button" variant="outline">
                Previous
              </Button>
              <Button disabled={list.page >= pages} onClick={() => setPage(list.page + 1)} size="sm" type="button" variant="outline">
                Next
              </Button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
