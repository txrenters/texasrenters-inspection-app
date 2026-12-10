'use client';

import { JOBBER_JOB_STANDING_LABEL, type JobCosts, type JobberJobDetails } from '@texasrenters/shared';
import { ExternalLinkIcon } from 'lucide-react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Suspense, type ReactNode } from 'react';

import { AddJobVisits } from '@/components/jobs/job-add-visits';
import { JobExpenses } from '@/components/jobs/job-expenses';
import { JobTimeEntries } from '@/components/jobs/job-time-entries';
import { BillingInvoices } from '@/components/jobs/jobber-billing';
import { JobberNotes } from '@/components/jobs/jobber-notes';
import { PageHeader } from '@/components/page-header';
import { ErrorState, PageSkeleton } from '@/components/states';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardAction, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { formatCurrency, formatDateTime, formatDay } from '@/lib/format';
import { businessToday } from '@/lib/clock';
import { useJobCosts } from '@/lib/job-cost-queries';
import { STANDING_BADGE, jobTypeLabel, jobberClientHref, laborDuration, useJobberJob } from '@/lib/jobber-jobs';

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

function JobView({ job }: { job: JobberJobDetails }) {
  // Time and expenses added in this app: this app's own database, read once as the page opens.
  const costs = useJobCosts(job.jobberJobId);
  const appCost = costs.data ? (costs.data.laborCostCents + costs.data.expenseCents) / 100 : 0;
  const inJobber = (words: string) =>
    job.url ? (
      <a className="text-primary font-medium underline underline-offset-2" href={job.url} rel="noreferrer" target="_blank">
        {words}
      </a>
    ) : null;

  return (
    <div className="space-y-4">
      <PageHeader
        actions={
          job.url ? (
            <Button asChild variant="outline">
              <a href={job.url} rel="noreferrer" target="_blank">
                <ExternalLinkIcon />
                Open in Jobber
              </a>
            </Button>
          ) : null
        }
        badges={<Badge variant={STANDING_BADGE[job.standing]}>{JOBBER_JOB_STANDING_LABEL[job.standing]}</Badge>}
        prominent
        title={job.title ?? (job.number ? `Job #${job.number}` : 'Job')}
      />
      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="min-w-0 space-y-4">
          <div className="grid items-start gap-4 md:grid-cols-2">
            <Card>
              <CardHeader>
                <CardTitle>
                  {job.clientId ? (
                    <Link className="text-primary underline-offset-2 hover:underline" href={jobberClientHref(job.clientId)}>
                      {job.client ?? 'Client'}
                    </Link>
                  ) : (
                    (job.client ?? 'Client')
                  )}
                </CardTitle>
              </CardHeader>
              <CardContent className="text-sm">
                <p className="text-muted-foreground">Property Address</p>
                {job.addressLines.length ? (
                  job.addressLines.map((line) => <p key={line}>{line}</p>)
                ) : (
                  <p className="text-muted-foreground">No address</p>
                )}
              </CardContent>
            </Card>
            <dl aria-label="Job details" className="bg-card divide-y rounded-xl border text-sm">
              <Fact label="Job #">{job.number ?? '—'}</Fact>
              <Fact label="Job type">{jobTypeLabel(job.jobType)}</Fact>
              <Fact label="Started on">{job.startDate ? formatDay(job.startDate, 'long') : '—'}</Fact>
              <Fact label="Ends on">{job.endDate ? formatDay(job.endDate, 'long') : '—'}</Fact>
              {job.completedAt ? <Fact label="Completed">{formatDay(job.completedAt, 'long')}</Fact> : null}
            </dl>
          </div>
          {job.instructions ? (
            <Card>
              <CardHeader>
                <CardTitle>Instructions</CardTitle>
              </CardHeader>
              <CardContent className="text-sm whitespace-pre-line">{job.instructions}</CardContent>
            </Card>
          ) : null}

          <Card>
            <CardHeader>
              <CardTitle>Product / Service</CardTitle>
            </CardHeader>
            <CardContent className="text-sm">
              {job.lineItems === null ? (
                <p className="text-muted-foreground" role="status">
                  The line items could not be read from Jobber. {inJobber('See them in Jobber')}
                </p>
              ) : job.lineItems.length ? (
                <div className="overflow-x-auto">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Line item</TableHead>
                        <TableHead className="text-right">Quantity</TableHead>
                        <TableHead className="text-right">Unit price</TableHead>
                        <TableHead className="text-right">Total</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {job.lineItems.map((line, index) => (
                        <TableRow key={`${line.name}-${index}`}>
                          <TableCell>
                            <p className="font-medium">{line.name ?? 'Line item'}</p>
                            {line.description ? <p className="text-muted-foreground whitespace-pre-line">{line.description}</p> : null}
                          </TableCell>
                          <TableCell className="text-right tabular-nums">{line.quantity ?? '—'}</TableCell>
                          <TableCell className="text-right tabular-nums">{line.unitPrice === null ? '—' : formatCurrency(line.unitPrice)}</TableCell>
                          <TableCell className="text-right tabular-nums">{line.totalPrice === null ? '—' : formatCurrency(line.totalPrice)}</TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              ) : (
                <p className="text-muted-foreground">No line items on this job.</p>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Labor</CardTitle>
            </CardHeader>
            <CardContent className="text-sm">
              {!job.labor ? (
                <p className="text-muted-foreground" role="status">
                  The time tracked to this job could not be read from Jobber. {inJobber('See it in Jobber')}
                </p>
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
              {/* Time added in this app (2026-12-10): kept here, never sent to Jobber. */}
              <AppCosts costs={costs}>
                {(data) => (
                  <JobTimeEntries entries={data.timeEntries} jobberJobId={job.jobberJobId} people={data.people} visits={job.visits ?? []} />
                )}
              </AppCosts>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Expenses</CardTitle>
            </CardHeader>
            <CardContent className="text-sm">
              {!job.expenses ? (
                <p className="text-muted-foreground" role="status">
                  The expenses for this job could not be read from Jobber. {inJobber('See them in Jobber')}
                </p>
              ) : job.expenses.length ? (
                <div className="overflow-x-auto">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Item</TableHead>
                        <TableHead>Date</TableHead>
                        <TableHead className="text-right">Amount</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {job.expenses.map((expense, index) => (
                        <TableRow key={`${expense.title}-${index}`}>
                          <TableCell>
                            <p className="font-medium">{expense.title ?? 'Expense'}</p>
                            {expense.description ? <p className="text-muted-foreground whitespace-pre-line">{expense.description}</p> : null}
                          </TableCell>
                          <TableCell className="whitespace-nowrap">{expense.date ? formatDay(expense.date, 'long') : '—'}</TableCell>
                          <TableCell className="text-right tabular-nums">{expense.total === null ? '—' : formatCurrency(expense.total)}</TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              ) : costs.data?.expenses.length ? null : (
                <p className="text-muted-foreground">No expenses on this job.</p>
              )}
              {/* Expenses added in this app (2026-12-10): kept here, never sent to Jobber. */}
              <AppCosts costs={costs}>
                {(data) => <JobExpenses expenses={data.expenses} jobberJobId={job.jobberJobId} people={data.people} />}
              </AppCosts>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Scheduled visits</CardTitle>
              {/* Jobber's + (2026-12-10): Add Single Visit / Add Multiple Visits, sent to Jobber at once. */}
              <CardAction>
                <AddJobVisits job={job} />
              </CardAction>
            </CardHeader>
            <CardContent className="text-sm">
              {job.visits === null ? (
                <p className="text-muted-foreground" role="status">
                  The visits could not be read from Jobber. {inJobber('See them in Jobber')}
                </p>
              ) : job.visits.length ? (
                <div className="overflow-x-auto">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Day</TableHead>
                        <TableHead>Visit</TableHead>
                        <TableHead>Team</TableHead>
                        <TableHead>Status</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {job.visits.map((visit) => (
                        <TableRow key={visit.jobberVisitId}>
                          <TableCell className="whitespace-nowrap">
                            {visit.date ? (
                              <Link className="text-primary underline-offset-2 hover:underline" href={`/schedule?view=day&date=${visit.date}`}>
                                {formatDay(visit.date, 'long')}
                              </Link>
                            ) : (
                              'No day yet'
                            )}
                            <p className="text-muted-foreground">{visit.startAt ? formatDateTime(visit.startAt) : visit.date ? 'Anytime' : ''}</p>
                          </TableCell>
                          <TableCell className="max-w-72">
                            <p className="truncate">{visit.title ?? 'Visit'}</p>
                            {visit.instructions ? <p className="text-muted-foreground truncate">{visit.instructions}</p> : null}
                          </TableCell>
                          <TableCell className="max-w-48 truncate">{visit.team.length ? visit.team.join(', ') : 'Unassigned'}</TableCell>
                          <TableCell>
                            <Badge variant={visit.completed ? 'success' : 'secondary'}>{visit.completed ? 'Completed' : 'To do'}</Badge>
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              ) : (
                <p className="text-muted-foreground">No visits on this job.</p>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Billing</CardTitle>
            </CardHeader>
            <CardContent className="text-sm">
              <BillingInvoices empty="No invoice for this job here yet." invoices={job.invoices ?? []} today={businessToday()} />
            </CardContent>
          </Card>
        </div>

        <aside className="space-y-4">
          {job.costing ? (
            <Card>
              <CardHeader>
                <CardTitle>Total cost to date</CardTitle>
              </CardHeader>
              <CardContent>
                <p className="text-heading text-3xl font-bold tabular-nums">{formatCurrency((job.costing.cost ?? 0) + appCost)}</p>
                <dl aria-label="Costs" className="mt-2 space-y-1 text-xs">
                  <Sum label="Revenue">{formatCurrency(job.costing.revenue ?? 0)}</Sum>
                  <Sum label="Cost">{formatCurrency((job.costing.cost ?? 0) + appCost)}</Sum>
                  {appCost ? (
                    // Said apart, so the total can be told from Jobber's own (2026-12-10).
                    <>
                      <Sum label="· in Jobber">{formatCurrency(job.costing.cost ?? 0)}</Sum>
                      <Sum label="· added in this app">{formatCurrency(appCost)}</Sum>
                    </>
                  ) : null}
                  <Sum label="Profit">
                    {appCost
                      ? formatCurrency((job.costing.revenue ?? 0) - (job.costing.cost ?? 0) - appCost)
                      : `${job.costing.profitPercent === null ? '' : `${Math.round(job.costing.profitPercent)}% · `}${formatCurrency(job.costing.profit ?? 0)}`}
                  </Sum>
                </dl>
              </CardContent>
            </Card>
          ) : (
            <Card>
              <CardHeader>
                <CardTitle>Total price</CardTitle>
              </CardHeader>
              <CardContent>
                <p className="text-heading text-3xl font-bold tabular-nums">{job.total === null ? '—' : formatCurrency(job.total)}</p>
                <p className="text-muted-foreground mt-1 text-xs">
                  Jobber&apos;s total for the job. Its cost and profit could not be read from Jobber. {inJobber('See them in Jobber')}
                </p>
              </CardContent>
            </Card>
          )}
          <Card>
            <CardHeader>
              <CardTitle>Notes</CardTitle>
            </CardHeader>
            <CardContent>
              <JobberNotes
                empty="No notes on this job."
                filesUnread={job.noteFiles === null}
                inJobber={inJobber}
                notes={job.notes}
                total={job.notesTotal}
              />
            </CardContent>
          </Card>
          <p className="text-muted-foreground text-xs" role="note">
            Read from Jobber {formatDateTime(job.readAt)}. Time and expenses added here stay in this app; only a visit added here is sent to Jobber.
          </p>
        </aside>
      </div>
    </div>
  );
}

/** This app's own entries for the job, once read; a line saying so when they could not be. */
function AppCosts({ costs, children }: { costs: ReturnType<typeof useJobCosts>; children: (data: JobCosts) => ReactNode }) {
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

function Sum({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex justify-between gap-3">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="tabular-nums">{children}</dd>
    </div>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[8rem_minmax(0,1fr)] gap-3 px-4 py-2.5">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="text-heading font-medium">{children}</dd>
    </div>
  );
}
