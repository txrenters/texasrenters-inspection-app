'use client';

import type { JobCosts, JobberJobDetails } from '@texasrenters/shared';
import type { ReactNode } from 'react';

import { JobTimeEntries } from '@/components/jobs/job-time-entries';
import { Button } from '@/components/ui/button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { formatDateTime, formatDay } from '@/lib/format';
import type { useJobCosts } from '@/lib/job-cost-queries';
import { laborDuration } from '@/lib/jobber-jobs';

/**
 * A Jobber job's timesheet: the time tracked to it in Jobber, then the time
 * added in this app (2026-12-10), which is kept here and never sent to Jobber.
 *
 * On the job's own page and in an inspection's side panel (the office,
 * 2026-12-15: "add the timesheet directly on the about this inspection side
 * drawer"); one component, so the two never say it differently.
 */
export function JobLabor({
  job,
  costs,
  inJobber,
  quietWhenUnread = false,
}: {
  job: JobberJobDetails;
  /**
   * Say nothing when Jobber's time could not be read: the card above already
   * shows the time from this app's own timesheet (2026-12-15: "it is okay if
   * we cant get the data time in jobber").
   */
  quietWhenUnread?: boolean;
  /** This app's own time and expenses for the job, as `useJobCosts` reads them. */
  costs: ReturnType<typeof useJobCosts>;
  inJobber: (words: string) => ReactNode;
}) {
  return (
    <>
      {!job.labor ? (
        quietWhenUnread ? null : (
        <p className="text-muted-foreground" role="status">
          The time tracked to this job could not be read from Jobber. {inJobber('See it in Jobber')}
          {/* Jobber's own reason, so a refusal can be told from a slow answer (2026-12-15). */}
          {job.unread?.labor ? <span className="mt-1 block text-xs">Jobber said: {job.unread.labor}</span> : null}
        </p>
        )
      ) : job.labor.length ? (
        <div className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Team</TableHead>
                <TableHead>Notes</TableHead>
                <TableHead>Date</TableHead>
                <TableHead className="text-right">Duration</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {job.labor.map((entry, index) => (
                <TableRow key={`${entry.startAt}-${index}`}>
                  <TableCell className="font-medium">{entry.person ?? 'Somebody'}</TableCell>
                  <TableCell className="max-w-64 whitespace-pre-line">{entry.note ?? ''}</TableCell>
                  <TableCell className="whitespace-nowrap">
                    {entry.date ? formatDay(entry.date, 'long') : '—'}
                    {entry.startAt ? (
                      <p className="text-muted-foreground">
                        {entry.endAt ? `${formatDateTime(entry.startAt)} – ${formatDateTime(entry.endAt)}` : `Clocked in ${formatDateTime(entry.startAt)}`}
                      </p>
                    ) : null}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {entry.endAt || entry.seconds !== null ? laborDuration(entry.seconds) : 'On the clock'}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      ) : costs.data?.timeEntries.length ? null : (
        <p className="text-muted-foreground">No time tracked to this job.</p>
      )}
      <AppCosts costs={costs}>
        {(data) => (
          <JobTimeEntries entries={data.timeEntries} jobberJobId={job.jobberJobId} people={data.people} visits={job.visits ?? []} />
        )}
      </AppCosts>
    </>
  );
}

/** This app's own entries for the job, once read; a line saying so when they could not be. */
export function AppCosts({ costs, children }: { costs: ReturnType<typeof useJobCosts>; children: (data: JobCosts) => ReactNode }) {
  if (costs.isError)
    return (
      <p className="text-muted-foreground mt-2 text-xs" role="status">
        What was added in this app could not be read.{' '}
        <Button className="h-auto p-0 text-xs" onClick={() => void costs.refetch()} variant="link">
          Try again
        </Button>
      </p>
    );
  return costs.data ? <div className="mt-3">{children(costs.data)}</div> : null;
}
