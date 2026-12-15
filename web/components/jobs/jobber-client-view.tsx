'use client';

import {
  JOBBER_JOB_STANDING_LABEL,
  type JobberClientDetails,
  type JobberClientVisit,
  type JobberClientWork,
  type JobberDayRow,
} from '@texasrenters/shared';
import { ExternalLinkIcon, MapPinIcon } from 'lucide-react';
import Link from 'next/link';
import { useState, type ReactNode } from 'react';

import { BillingInvoices } from '@/components/jobs/jobber-billing';
import { JobberNotes } from '@/components/jobs/jobber-notes';
import { PageHeader } from '@/components/page-header';
import { VisitDetailsDialog } from '@/components/schedule/jobber-visit-popup';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { businessToday } from '@/lib/clock';
import { formatCurrency, formatDateTime, formatDay, humanize } from '@/lib/format';
import { STANDING_BADGE, jobberJobHref } from '@/lib/jobber-jobs';
import { cn } from '@/lib/utils';

/**
 * One Jobber client, laid out as Jobber's own client page (the office,
 * 2026-12-04, with that page beside a visit's popup: "when property is click,
 * it will go to property page ... create that one"): its contact details, its
 * properties, the work for it, its billing, its schedule, and at the side what
 * it has paid, what it owes, and its notes.
 *
 * Read-only. One request to this app an open, nothing polled. The server reads
 * Jobber for the name, contacts and notes at most once in five minutes a
 * client; the properties, work, schedule and billing are this app's own
 * copies, so they hold what the sync and the invoice copy hold -- the page
 * says so, and points to Jobber for the rest.
 *
 * A row of the Client schedule opens Jobber's Visit details window, the same
 * one a card on the Schedule opens (the office, 2026-12-08, with Jobber's
 * beside it: "we should add a modal when clicked to each card"). That is one
 * read of that visit from Jobber a click, kept five minutes here and capped a
 * day by the server; opening the page reads none. Read-only on this page:
 * Mark Complete and Edit are the Schedule's.
 *
 * `embedded` is the same view inside a property's own page (the office,
 * 2026-12-16: "can we integrate together? because we are removing jobber as
 * we speak"): the property's page already has the title, so the client's name
 * is a line above its details and not a second page heading.
 */
/** The one property here a client is, or null: none linked, or more than one. */
export function onePropertyOf(properties: readonly { buildingId: string | null }[]): string | null {
  const linked = [...new Set(properties.flatMap((property) => (property.buildingId ? [property.buildingId] : [])))];
  return linked.length === 1 ? linked[0]! : null;
}

const WORK_KINDS = ['ALL', 'JOB', 'QUOTE', 'REQUEST'] as const;
const WORK_LABEL: Record<(typeof WORK_KINDS)[number], string> = { ALL: 'All', JOB: 'Jobs', QUOTE: 'Quotes', REQUEST: 'Requests' };

export function ClientView({ client, embedded = false }: { client: JobberClientDetails; embedded?: boolean }) {
  const today = businessToday();
  const [kind, setKind] = useState<(typeof WORK_KINDS)[number]>('ALL');
  // The visit whose details window is open. Kept while it closes, so the window does not empty as it fades.
  const [shown, setShown] = useState<JobberClientVisit | null>(null);
  const [open, setOpen] = useState(false);
  const show = (visit: JobberClientVisit) => {
    setShown(visit);
    setOpen(true);
  };
  const inJobber = (words: string) =>
    client.url ? (
      <a className="text-primary font-medium underline underline-offset-2" href={client.url} rel="noreferrer" target="_blank">
        {words}
      </a>
    ) : null;
  const openInJobber = client.url ? (
    <Button asChild size={embedded ? 'sm' : 'default'} variant="outline">
      <a href={client.url} rel="noreferrer" target="_blank">
        <ExternalLinkIcon />
        Open in Jobber
      </a>
    </Button>
  ) : null;
  const work = client.work.filter((item) => kind === 'ALL' || item.kind === kind);
  const phone = client.phones.find((entry) => entry.primary) ?? client.phones[0];
  const email = client.emails.find((entry) => entry.primary) ?? client.emails[0];

  return (
    <div className="space-y-4">
      {embedded ? (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="flex min-w-0 flex-wrap items-center gap-2 text-sm">
            <span className="text-muted-foreground">Client in Jobber</span>
            <span className="truncate font-medium">{client.name ?? client.companyName ?? 'Client'}</span>
            <Badge variant={client.archived ? 'secondary' : 'success'}>{client.archived ? 'Archived' : 'Active'}</Badge>
          </p>
          {openInJobber}
        </div>
      ) : (
        <PageHeader
          actions={openInJobber}
          badges={<Badge variant={client.archived ? 'secondary' : 'success'}>{client.archived ? 'Archived' : 'Active'}</Badge>}
          prominent
          title={client.name ?? client.companyName ?? 'Client'}
        />
      )}
      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="min-w-0 space-y-4">
          <dl aria-label="Client details" className="bg-card divide-y rounded-xl border text-sm">
            <Fact label="Phone">{phone ? <a href={`tel:${phone.number}`}>{phone.number}</a> : '—'}</Fact>
            <Fact label="Main email">
              {email ? (
                <a className="text-primary underline underline-offset-2" href={`mailto:${email.address}`}>
                  {email.address}
                </a>
              ) : (
                '—'
              )}
            </Fact>
            {client.companyName && client.companyName !== client.name ? <Fact label="Company">{client.companyName}</Fact> : null}
            {client.billingAddress ? <Fact label="Billing address">{client.billingAddress}</Fact> : null}
          </dl>

          <Card>
            <CardHeader>
              <CardTitle>Properties</CardTitle>
            </CardHeader>
            <CardContent className="text-sm">
              {client.properties.length ? (
                <ul aria-label="Properties" className="divide-y">
                  {client.properties.map((property) => (
                    <li className="flex items-center justify-between gap-3 py-2 first:pt-0 last:pb-0" key={property.jobberPropertyId ?? property.address}>
                      {property.buildingId ? (
                        // The property's own page here, when the office has linked it to a building.
                        <Link className="text-primary font-medium underline-offset-2 hover:underline" href={`/properties/${property.buildingId}`}>
                          {property.address}
                        </Link>
                      ) : (
                        <span className="font-medium">{property.address}</span>
                      )}
                      <MapPinIcon aria-hidden className="text-muted-foreground size-4 shrink-0" />
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-muted-foreground">No property of this client is here yet. {inJobber('See them in Jobber')}</p>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Work overview</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3 text-sm">
              <div aria-label="Kind of work" className="flex flex-wrap gap-2" role="group">
                {WORK_KINDS.map((option) => (
                  <button
                    aria-pressed={kind === option}
                    className={cn(
                      'focus-visible:ring-ring/50 rounded-full border px-3 py-1 text-xs font-medium outline-none focus-visible:ring-[3px]',
                      kind === option ? 'bg-primary text-primary-foreground border-primary' : 'hover:bg-accent',
                    )}
                    key={option}
                    onClick={() => setKind(option)}
                    type="button"
                  >
                    {WORK_LABEL[option]}
                  </button>
                ))}
              </div>
              {work.length ? (
                <div className="overflow-x-auto">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Item</TableHead>
                        <TableHead>Date</TableHead>
                        <TableHead>Status</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {work.map((item) => (
                        <TableRow key={`${item.kind}-${item.jobberId}`}>
                          <TableCell>
                            <WorkName item={item} />
                            {item.title ? <p className="text-muted-foreground max-w-80 truncate">{item.title}</p> : null}
                          </TableCell>
                          <TableCell className="whitespace-nowrap">
                            {item.kind === 'JOB' ? <p className="text-muted-foreground">Scheduled for</p> : null}
                            {item.date ? formatDay(item.date, 'long') : 'Not scheduled'}
                          </TableCell>
                          <TableCell>
                            {item.standing ? (
                              <Badge variant={STANDING_BADGE[item.standing]}>{JOBBER_JOB_STANDING_LABEL[item.standing]}</Badge>
                            ) : (
                              <Badge variant="secondary">{humanize(item.status)}</Badge>
                            )}
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              ) : (
                <p className="text-muted-foreground">Nothing of this kind is here for this client.</p>
              )}
              <p className="text-muted-foreground text-xs">
                The jobs the sync has a visit of. Invoices are under Billing. {inJobber('See everything in Jobber')}
              </p>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Billing</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4 text-sm">
              <BillingInvoices empty="No invoice for this client here yet." invoices={client.invoices} today={today} />
              {client.payments.length ? (
                <div className="overflow-x-auto">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Item</TableHead>
                        <TableHead>Applied to</TableHead>
                        <TableHead>Date</TableHead>
                        <TableHead className="text-right">Amount</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {client.payments.map((payment, index) => (
                        <TableRow key={`${payment.invoiceId}-${payment.paidOn}-${index}`}>
                          <TableCell className="font-medium">Payment</TableCell>
                          <TableCell>
                            <Link className="text-primary underline-offset-2 hover:underline" href={`/invoices/${payment.invoiceId}`}>
                              {payment.invoiceNumber ? `Invoice #${payment.invoiceNumber}` : 'Invoice'}
                            </Link>
                          </TableCell>
                          <TableCell className="whitespace-nowrap">{formatDay(payment.paidOn, 'long')}</TableCell>
                          <TableCell className="text-right tabular-nums">{formatCurrency(-payment.amount)}</TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              ) : null}
              <p className="flex justify-between border-t pt-3 font-semibold">
                <span>Current balance</span>
                <span className="tabular-nums">{formatCurrency(client.balance)}</span>
              </p>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Client schedule</CardTitle>
            </CardHeader>
            <CardContent className="text-sm">
              {client.visits.length ? (
                <div className="overflow-x-auto">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Schedule</TableHead>
                        <TableHead>Title</TableHead>
                        <TableHead>Assigned</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {client.visits.map((visit) => (
                        // The whole row opens the visit, as Jobber's does; its own links still go where they say.
                        <TableRow
                          className={cn('hover:bg-accent/50 cursor-pointer', visit.completed && 'bg-muted/40')}
                          key={visit.jobberVisitId}
                          onClick={() => show(visit)}
                        >
                          <TableCell className="whitespace-nowrap">
                            {visit.date ? (
                              <Link
                                className="text-primary font-medium underline-offset-2 hover:underline"
                                href={`/schedule?view=day&date=${visit.date}`}
                                onClick={(event) => event.stopPropagation()}
                              >
                                {formatDay(visit.date, 'long')}
                              </Link>
                            ) : (
                              <span className="font-medium">Unscheduled</span>
                            )}
                            {visit.startAt ? <p className="text-muted-foreground">{formatDateTime(visit.startAt)}</p> : null}
                            {visit.completed ? <p className="text-muted-foreground">Completed</p> : null}
                          </TableCell>
                          <TableCell className="max-w-96">
                            <p className="truncate">
                              {visit.jobberJobId && visit.jobNumber ? (
                                <>
                                  Visit for{' '}
                                  <Link
                                    className="text-primary underline-offset-2 hover:underline"
                                    href={jobberJobHref(visit.jobberJobId)}
                                    onClick={(event) => event.stopPropagation()}
                                  >
                                    Job #{visit.jobNumber}
                                  </Link>
                                  {' - '}
                                </>
                              ) : null}
                              {/* What the keyboard opens the visit with: a row is not something to tab to. */}
                              <button
                                aria-haspopup="dialog"
                                className="focus-visible:ring-ring/50 rounded text-left outline-none hover:underline focus-visible:ring-[3px]"
                                onClick={(event) => {
                                  event.stopPropagation();
                                  show(visit);
                                }}
                                type="button"
                              >
                                {visit.title ?? 'Visit'}
                              </button>
                            </p>
                            {visit.instructions ? <p className="text-muted-foreground truncate">{visit.instructions}</p> : null}
                          </TableCell>
                          <TableCell className="max-w-48 truncate">{visit.team.length ? visit.team.join(', ') : 'Unassigned'}</TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              ) : (
                <p className="text-muted-foreground">No visit for this client is here yet.</p>
              )}
            </CardContent>
          </Card>
        </div>

        <aside className="space-y-4">
          <Card>
            <CardHeader>
              <CardTitle>Overview</CardTitle>
            </CardHeader>
            <CardContent>
              <p className="text-heading text-2xl font-bold tabular-nums">{formatCurrency(client.lifetimeValue)}</p>
              <p className="text-muted-foreground text-xs">Lifetime value</p>
              <p className="text-heading mt-3 text-2xl font-bold tabular-nums">{formatCurrency(client.balance)}</p>
              <p className="text-muted-foreground text-xs">Current balance</p>
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>Notes</CardTitle>
            </CardHeader>
            <CardContent>
              <JobberNotes
                empty="No notes on this client."
                filesUnread={client.noteFiles === null}
                inJobber={inJobber}
                notes={client.notes}
                total={client.notesTotal}
              />
            </CardContent>
          </Card>
          <p className="text-muted-foreground text-xs" role="note">
            Read from Jobber {formatDateTime(client.readAt)}. The money is from the invoices and payments this app holds. This page changes
            nothing in Jobber.
          </p>
        </aside>
      </div>
      {shown ? (
        <VisitDetailsDialog
          date={shown.date ?? today}
          jobberVisitId={shown.jobberVisitId}
          onOpenChange={setOpen}
          open={open}
          row={rowOf(shown)}
        />
      ) : null}
    </div>
  );
}

/**
 * A visit of the Client schedule as the Visit details window takes one: what
 * this page already holds of it, shown until Jobber's own copy is read.
 */
function rowOf(visit: JobberClientVisit): JobberDayRow {
  return {
    key: `jobber:${visit.jobberVisitId}`,
    inspectionId: null,
    jobberVisitId: visit.jobberVisitId,
    property: visit.title ?? 'Visit',
    inspectionType: null,
    status: null,
    technicianId: null,
    here: null,
    jobber: {
      startAt: visit.startAt,
      technician: visit.team.join(', ') || null,
      title: visit.title,
      completed: visit.completed,
      details: visit.instructions,
      jobNumber: visit.jobNumber,
      jobId: visit.jobberJobId,
    },
    state: 'MATCHES',
    differences: [],
    waitingToSend: false,
    importNote: null,
    jobberWork: true,
  };
}

/** A job opens its page here; a quote and a request have none yet, and are named only. */
function WorkName({ item }: { item: JobberClientWork }) {
  const name =
    item.kind === 'JOB'
      ? `Job${item.number ? ` #${item.number}` : ''}`
      : item.kind === 'QUOTE'
        ? `Quote${item.number ? ` #${item.number}` : ''}`
        : 'Request';
  return item.kind === 'JOB' ? (
    <Link className="text-primary font-medium underline-offset-2 hover:underline" href={jobberJobHref(item.jobberId)}>
      {name}
    </Link>
  ) : (
    <span className="font-medium">{name}</span>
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
