'use client';

import Link from 'next/link';

import type { JobberMismatch, JobberMismatchCheck } from '@texasrenters/shared';

import { DataTable, type Column } from '@/components/data-table';
import { EmptyState } from '@/components/states';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { EMPTY, formatCount, formatDateTime, formatRelative, formatScheduledDate, humanize } from '@/lib/format';
import { JOBBER_DAY_LABEL, jobberDayTone } from '@/lib/jobber-day';

/** The Day view for one day, against Jobber: where each difference is put right. */
const dayHref = (date: string) => `/schedule?mode=compare&view=day&date=${date}`;

const COLUMNS: Column<JobberMismatch>[] = [
  {
    key: 'work',
    header: 'Work',
    primary: true,
    cell: (row) => (
      <div className="min-w-0">
        <div className="truncate font-medium">
          {row.inspectionId ? (
            <Link className="hover:underline" href={`/inspections/${row.inspectionId}`}>
              {row.property}
            </Link>
          ) : (
            row.property
          )}
        </div>
        <div className="text-muted-foreground truncate text-xs">
          {row.workOrder ? 'Work order' : row.inspectionType ? humanize(row.inspectionType) : (row.jobber?.title ?? EMPTY)}
        </div>
      </div>
    ),
  },
  {
    key: 'day',
    header: 'Day',
    cell: (row) => (
      <Link className="whitespace-nowrap hover:underline" href={dayHref(row.date)}>
        {formatScheduledDate(row.date)}
      </Link>
    ),
  },
  {
    key: 'differs',
    header: 'What differs',
    cell: (row) => {
      const tone = jobberDayTone(row.state);
      return (
        <div className="min-w-0 space-y-0.5">
          <Badge variant={tone === 'muted' ? 'secondary' : tone}>{JOBBER_DAY_LABEL[row.state]}</Badge>
          <div className="text-muted-foreground text-xs">{row.differences.join(' · ')}</div>
          {row.waitingToSend ? (
            <div className="text-muted-foreground text-xs">A change of ours is still going to Jobber.</div>
          ) : null}
        </div>
      );
    },
  },
  {
    key: 'here',
    header: 'Here',
    hideBelow: 'md',
    cell: (row) => (row.here ? (row.here.technician ?? 'Nobody') : EMPTY),
  },
  {
    key: 'jobber',
    header: 'Jobber',
    hideBelow: 'md',
    cell: (row) => (row.jobber ? (row.jobber.technician ?? 'Nobody named') : EMPTY),
  },
  {
    key: 'since',
    header: 'Since',
    hideBelow: 'lg',
    cell: (row) => <span className="whitespace-nowrap">{formatScheduledDate(row.since)}</span>,
  },
];

/**
 * The daily check that work here and in Jobber agree (2026-12-04), on the
 * Jobber page: what is out of step from a week back to two weeks ahead, and
 * for how long. The server makes it every morning at 6, Texas time, from what
 * the sync stored; Check now makes it again after something is put right.
 */
export function JobberMismatches({
  check,
  canCheck,
  checking,
  checkError,
  onCheck,
}: {
  check: JobberMismatchCheck | null;
  canCheck: boolean;
  checking: boolean;
  checkError: Error | null;
  onCheck: () => void;
}) {
  const checkNow = canCheck ? (
    <Button disabled={checking} onClick={onCheck} size="sm" variant="outline">
      {checking ? <Spinner className="size-4" /> : null}
      {checking ? 'Checking…' : 'Check now'}
    </Button>
  ) : null;

  if (!check)
    return (
      <EmptyState
        description="The check runs every morning at 6, Texas time, and lists everything here and in Jobber that disagrees."
        title="Not checked yet"
      >
        {checkNow}
      </EmptyState>
    );

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-muted-foreground text-sm">
          Checked <span title={formatDateTime(check.checkedAt)}>{formatRelative(check.checkedAt)}</span>
          {check.trigger === 'CONSOLE' ? ' from the console' : ''}, {formatScheduledDate(check.from)} to{' '}
          {formatScheduledDate(check.to)}.
        </p>
        {checkNow}
      </div>

      {checkError ? (
        <Alert variant="destructive">
          <AlertDescription>The check could not be run: {checkError.message}</AlertDescription>
        </Alert>
      ) : null}

      {/* What the check compared is only as fresh as the sync's last finished run. */}
      {check.syncStale ? (
        <Alert variant="destructive">
          <AlertDescription>
            The Jobber sync had not finished a run since{' '}
            {check.syncCompletedAt ? formatDateTime(check.syncCompletedAt) : 'it was connected'} when this was
            checked, so this compares what Jobber said then.
          </AlertDescription>
        </Alert>
      ) : null}

      {check.mismatches.length ? (
        <DataTable
          columns={COLUMNS}
          label="Work out of step with Jobber"
          rowKey={(row) => row.key}
          rows={check.mismatches}
        />
      ) : (
        <EmptyState
          description={`From ${formatScheduledDate(check.from)} to ${formatScheduledDate(check.to)}.`}
          title="Everything here matches Jobber"
        />
      )}

      {check.otherWork ? (
        <p className="text-muted-foreground text-xs">
          {formatCount(check.otherWork)} more {check.otherWork === 1 ? 'visit' : 'visits'} in Jobber on these days{' '}
          {check.otherWork === 1 ? 'is' : 'are'} not an inspection here (cleaning, turnovers, repairs). The Day view and
          the technician map show each one.
        </p>
      ) : null}
    </div>
  );
}
