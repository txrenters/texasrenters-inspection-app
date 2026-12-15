'use client';

import type { JobAutoLabor as JobAutoLaborData } from '@texasrenters/shared';
import { useQuery } from '@tanstack/react-query';

import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { api } from '@/lib/api';
import { formatDay, formatDuration, formatTime } from '@/lib/format';

/**
 * A job's labor, from the automatic timesheet (the office, 2026-12-15, asked
 * what tracks a technician's time once Jobber is removed: "Automatic time
 * first. If the phone was at the property that day, Labor shows that: arrival,
 * departure, hours inside").
 *
 * Laid out as Jobber's Labor table -- Team, Date, Duration, and a total -- but
 * nobody clocked in: the hours are how long the technician's phone was inside
 * the property's circle on the job's day, as the Timesheet page has them.
 *
 * One request to this app as the page opens, kept five minutes; nothing is
 * polled. The server reads what the timesheet already wrote -- no phone, map
 * provider or Jobber is asked anything for it.
 */
export const useJobAutoLabor = (inspectionId: string) =>
  useQuery({
    queryKey: ['admin', 'time-tracking', 'job-labor', inspectionId] as const,
    queryFn: ({ signal }) =>
      api<JobAutoLaborData>(`/api/v1/admin/time-tracking/jobs/${encodeURIComponent(inspectionId)}/labor`, { signal }),
    enabled: Boolean(inspectionId),
    staleTime: 5 * 60_000,
    refetchOnWindowFocus: false,
    retry: false,
  });

export function JobAutoLabor({ inspectionId }: { inspectionId: string }) {
  const labor = useJobAutoLabor(inspectionId);

  if (labor.isLoading)
    return (
      <div aria-label="Reading the timesheet" className="grid gap-2" role="status">
        <Skeleton className="h-4 w-3/4" />
        <Skeleton className="h-4 w-1/2" />
      </div>
    );
  if (labor.isError || !labor.data)
    return (
      <p className="text-muted-foreground" role="status">
        {labor.error?.message ?? 'The time at this property could not be read.'}
      </p>
    );
  const { rows, totalSeconds, sharedWithJobs } = labor.data;
  if (!rows.length)
    return (
      <p className="text-muted-foreground" data-testid="no-auto-labor">
        No time at this property yet. It is read from the technician&apos;s phone while their shift is on, and shows here a few
        minutes after they have been at the property.
      </p>
    );

  return (
    <div className="grid gap-2">
      <div className="overflow-x-auto">
        <Table aria-label="Time at the property">
          <TableHeader>
            <TableRow>
              <TableHead>Team</TableHead>
              <TableHead>Date</TableHead>
              <TableHead className="text-right">Duration</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((row) => (
              <TableRow key={`${row.technicianId}-${row.date}`}>
                <TableCell className="font-medium">{row.technician}</TableCell>
                <TableCell className="whitespace-nowrap">
                  {formatDay(row.date, 'long')}
                  <p className="text-muted-foreground">
                    {formatTime(row.arrivedAt)} – {formatTime(row.leftAt)}
                    {row.corrected ? ' · corrected by the office' : ''}
                  </p>
                </TableCell>
                <TableCell className="text-right tabular-nums">{formatDuration(row.seconds)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
          <TableFooter>
            <TableRow>
              <TableCell className="font-semibold" colSpan={2}>
                Total
              </TableCell>
              <TableCell className="text-right font-semibold tabular-nums">{formatDuration(totalSeconds)}</TableCell>
            </TableRow>
          </TableFooter>
        </Table>
      </div>
      <p className="text-muted-foreground text-xs" role="note">
        From the timesheet: the time the phone was inside the property&apos;s circle, between first arriving and last leaving.
        {sharedWithJobs
          ? ` ${sharedWithJobs === 1 ? 'Another job was' : `${sharedWithJobs} other jobs were`} at this property the same day: this is the whole stay, not this job's part of it.`
          : ''}
      </p>
    </div>
  );
}
