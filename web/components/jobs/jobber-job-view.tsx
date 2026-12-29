'use client';

import { JOBBER_JOB_STANDING_LABEL, type JobberJobDetails } from '@texasrenters/shared';
import { ExternalLinkIcon, FilePlusIcon } from 'lucide-react';
import Link from 'next/link';
import type { ReactNode } from 'react';

import { AddJobVisits } from '@/components/jobs/job-add-visits';
import { JobExpenses } from '@/components/jobs/job-expenses';
import { AppCosts, JobLabor } from '@/components/jobs/job-labor';
import { BillingInvoices } from '@/components/jobs/jobber-billing';
import { JobPageNotes } from '@/components/jobs/job-page-notes';
import { JobberNotes } from '@/components/jobs/jobber-notes';
import { PageHeader } from '@/components/page-header';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardAction, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { usePermissions } from '@/lib/auth';
import { formatCurrency, formatDateTime, formatDay } from '@/lib/format';
import { businessToday } from '@/lib/clock';
import { useJobCosts } from '@/lib/job-cost-queries';
import { STANDING_BADGE, jobTypeLabel, jobberClientHref } from '@/lib/jobber-jobs';

/**
 * A job in Jobber's own layout: the page of a Jobber job, and the frame of
 * every job and inspection here (the office, 2026-12-15, with Jobber's job
 * page beside the inspection detail: "why job always go to inspection detail,
 * can we just make all the same layout as jobber? ... we are removing jobber
 * ... the job details to be exactly look like jobber, inspection or not").
 *
 * `source` says where the job was read from. `jobber` is Jobber's copy,
 * as before. `app` is this app's own record laid out the same way, for a
 * job Jobber does not have or could not be read for: nothing on the page is
 * asked of Jobber then, and what Jobber alone holds -- its line items, its
 * time and its costs -- is said to be none here, not left as an empty box.
 *
 * A page that is more than the job (an inspection's rooms, a work order's
 * estimate) passes its own buttons, badges and sections: `children` go
 * under the job's facts, where the work is read, and `billing`, `notes`
 * and `aside` take the place of, or join, the cards at the side.
 */
/** One way to start an invoice for the job: where it goes and what its button says. */
export interface InvoiceStart {
  key: string;
  href: string;
  label: string;
}

export function JobView({
  job,
  source = 'jobber',
  actions,
  badges,
  clientHref,
  hideInstructions = false,
  children,
  billing,
  notes,
  aside,
  labor,
  invoiceStarts,
}: {
  job: JobberJobDetails;
  source?: 'jobber' | 'app';
  /** The page's own buttons, before Open in Jobber. */
  actions?: ReactNode;
  /** In place of where the job stands by its visits: the page's own word for it. */
  badges?: ReactNode;
  /** Where the client's name goes, when it is not Jobber's client page. */
  clientHref?: string;
  /** The page shows the visit's instructions itself. */
  hideInstructions?: boolean;
  children?: ReactNode;
  /** In place of the job's invoices card. */
  billing?: ReactNode;
  /** In place of Jobber's notes. */
  notes?: ReactNode;
  /** More cards for the side, after the total. */
  aside?: ReactNode;
  /** The time at the property from this app's own timesheet: first in the Labor card. */
  labor?: ReactNode;
  /** In place of the invoices the job's own visits start, under the total. */
  invoiceStarts?: InvoiceStart[];
}) {
  const here = source === 'app';
  // Time and expenses added in this app: this app's own database, read once as the page opens.
  const costs = useJobCosts(here ? '' : job.jobberJobId);
  const appCost = costs.data ? (costs.data.laborCostCents + costs.data.expenseCents) / 100 : 0;
  // No "See it in Jobber" beside a part that could not be read (the office, 2026-12-15, as Jobber is
  // being removed: "remove the see it in jobber"). The page's one way out to Jobber is its button.
  const inJobber: (words: string) => ReactNode = () => null;
  /**
   * Generate invoice, under the total (the office, 2026-12-17: "put back the
   * generate invoice button ... under the total cost card"; it had sat at the
   * top of the side column before the page took Jobber's layout, and since
   * then only in Billing at the foot of the page). For any job, at any stage
   * ("jobs and work orders should be able to generate an invoice"; asked
   * which, "any job, any stage"): each visit an inspection here carries, done
   * or not. A job none of whose visits is here yet is invoiced to its property,
   * chosen on the form. Only for an account that may make invoices.
   */
  const { has } = usePermissions();
  const carried = (job.visits ?? []).filter((visit) => visit.inspection);
  const starts: InvoiceStart[] = !has('invoices:manage')
    ? []
    : (invoiceStarts ??
      (carried.length
        ? carried.map((visit) => ({
            key: visit.jobberVisitId,
            href: `/invoices/new?inspection=${encodeURIComponent(visit.inspection!.id)}`,
            // As the inspection's page says it: a job invoiced already takes another only on purpose.
            label:
              carried.length > 1
                ? `Generate invoice · ${visit.date ? formatDay(visit.date) : 'no day yet'}`
                : job.invoices?.length
                  ? 'Generate another invoice'
                  : 'Generate invoice',
          }))
        : [{ key: 'property', href: '/invoices/new', label: 'Generate invoice' }]));

  return (
    <div className="space-y-4">
      <PageHeader
        actions={
          <>
            {actions}
            {job.url ? (
              <Button asChild variant="outline">
                <a href={job.url} rel="noreferrer" target="_blank">
                  <ExternalLinkIcon />
                  Open in Jobber
                </a>
              </Button>
            ) : null}
          </>
        }
        badges={badges ?? <Badge variant={STANDING_BADGE[job.standing]}>{JOBBER_JOB_STANDING_LABEL[job.standing]}</Badge>}
        prominent
        title={job.title ?? (job.number ? `Job #${job.number}` : 'Job')}
      />
      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="min-w-0 space-y-4">
          <div className="grid items-start gap-4 md:grid-cols-2">
            <Card>
              <CardHeader>
                <CardTitle>
                  {clientHref || job.clientId ? (
                    <Link className="text-primary underline-offset-2 hover:underline" href={clientHref ?? jobberClientHref(job.clientId!)}>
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
          {job.instructions && !hideInstructions ? (
            <Card>
              <CardHeader>
                <CardTitle>Instructions</CardTitle>
              </CardHeader>
              <CardContent className="text-sm whitespace-pre-line wrap-anywhere">{job.instructions}</CardContent>
            </Card>
          ) : null}

          {children}

          <Card>
            <CardHeader>
              <CardTitle>Product / Service</CardTitle>
            </CardHeader>
            <CardContent className="text-sm">
              {here ? (
                <p className="text-muted-foreground">No line items on this job.</p>
              ) : job.lineItems === null ? (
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
              {/* The time at the property from this app's own timesheet, first (2026-12-15); then Jobber's
                  and what was added by hand, where there is a Jobber job to hold them. */}
              {labor}
              {here ? (
                labor ? null : (
                  <p className="text-muted-foreground">No time is tracked to this job here yet.</p>
                )
              ) : (
                <div className={labor ? 'mt-3' : undefined}>
                  <JobLabor costs={costs} inJobber={inJobber} job={job} quietWhenUnread={Boolean(labor)} />
                </div>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Expenses</CardTitle>
            </CardHeader>
            <CardContent className="text-sm">
              {here ? (
                <p className="text-muted-foreground">No expenses on this job.</p>
              ) : !job.expenses ? (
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
              {here ? null : (
                <AppCosts costs={costs}>
                  {(data) => <JobExpenses expenses={data.expenses} jobberJobId={job.jobberJobId} people={data.people} />}
                </AppCosts>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Scheduled visits</CardTitle>
              {/* Jobber's + (2026-12-10): Add Single Visit / Add Multiple Visits, sent to Jobber at once. */}
              {here ? null : (
                <CardAction>
                  <AddJobVisits job={job} />
                </CardAction>
              )}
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

          {billing ?? (
            <Card>
              <CardHeader>
                <CardTitle>Billing</CardTitle>
              </CardHeader>
              <CardContent className="text-sm">
                <BillingInvoices empty="No invoice for this job here yet." invoices={job.invoices ?? []} today={businessToday()} />
              </CardContent>
            </Card>
          )}
        </div>

        {/* `min-w-0`: a card's long unbroken line (a link in a note) must wrap, never widen the column. */}
        <aside className="min-w-0 space-y-4">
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
                <CardTitle>{here ? 'Total cost to date' : 'Total price'}</CardTitle>
              </CardHeader>
              <CardContent>
                <p className="text-heading text-3xl font-bold tabular-nums">{job.total === null ? '—' : formatCurrency(job.total)}</p>
                <p className="text-muted-foreground mt-1 text-xs">
                  {here ? (
                    'No revenue or cost is kept for this job here yet.'
                  ) : (
                    <>
                      Jobber&apos;s total for the job. Its cost and profit could not be read from Jobber. {inJobber('See them in Jobber')}
                    </>
                  )}
                </p>
              </CardContent>
            </Card>
          )}
          {starts.length ? (
            <section aria-label="Generate invoice" className="grid gap-2">
              {starts.map((start) => (
                <Button asChild className="w-full" key={start.key} variant="outline">
                  <Link href={start.href}>
                    <FilePlusIcon />
                    {start.label}
                  </Link>
                </Button>
              ))}
              {starts.length === 1 && starts[0]!.key === 'property' ? (
                <p className="text-muted-foreground text-xs">
                  No visit of this job is in this app yet, so the invoice is made out to its property, chosen on the form.
                </p>
              ) : null}
            </section>
          ) : null}
          {aside}
          {notes ?? (
            <Card>
              <CardHeader>
                <CardTitle>Notes</CardTitle>
              </CardHeader>
              <CardContent>
                {here ? (
                  <JobberNotes
                    empty="No notes on this job."
                    filesUnread={job.noteFiles === null}
                    inJobber={inJobber}
                    notes={job.notes}
                    total={job.notesTotal}
                  />
                ) : (
                  // Jobber's own card: its plus when there is none, its box to write in when there are (2026-12-28).
                  <JobPageNotes
                    filesUnread={job.noteFiles === null}
                    inJobber={inJobber}
                    jobberJobId={job.jobberJobId}
                    jobberNotes={job.notes}
                    jobberTotal={job.notesTotal}
                  />
                )}
              </CardContent>
            </Card>
          )}
          <p className="text-muted-foreground text-xs" role="note">
            {here
              ? `From this app's own record. Nothing on this page was read from Jobber.`
              : `Read from Jobber ${formatDateTime(job.readAt)}. Time, expenses and notes added here stay in this app; only a visit added here is sent to Jobber.`}
          </p>
        </aside>
      </div>
    </div>
  );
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
