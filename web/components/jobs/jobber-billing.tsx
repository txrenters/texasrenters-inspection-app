'use client';

import type { JobberBillingInvoice } from '@texasrenters/shared';
import Link from 'next/link';

import { Badge } from '@/components/ui/badge';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { formatCurrency, formatDay } from '@/lib/format';
import { invoiceStanding } from '@/lib/jobber-jobs';

/**
 * Jobber's Billing table for a job or a client: each invoice with its due
 * date, where it stands, its total and what is still owed. The invoices are
 * this app's own copy of them, and each opens its page here.
 */
export function BillingInvoices({
  invoices,
  today,
  empty,
}: {
  invoices: readonly JobberBillingInvoice[];
  /** The Texas day, to say which are past due. */
  today: string;
  empty: string;
}) {
  if (!invoices.length) return <p className="text-muted-foreground">{empty}</p>;
  return (
    <div className="overflow-x-auto">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Invoice</TableHead>
            <TableHead>Due date</TableHead>
            <TableHead>Status</TableHead>
            <TableHead>Subject</TableHead>
            <TableHead className="text-right">Total</TableHead>
            <TableHead className="text-right">Balance</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {invoices.map((invoice) => {
            const standing = invoiceStanding(invoice, today);
            return (
              <TableRow key={invoice.id}>
                <TableCell className="whitespace-nowrap">
                  <Link className="text-primary font-medium underline-offset-2 hover:underline" href={`/invoices/${invoice.id}`}>
                    {invoice.number ? `Invoice #${invoice.number}` : 'Invoice'}
                  </Link>
                </TableCell>
                <TableCell className="whitespace-nowrap">{invoice.dueOn ? formatDay(invoice.dueOn, 'long') : '—'}</TableCell>
                <TableCell>
                  <Badge variant={standing.variant}>{standing.label}</Badge>
                </TableCell>
                <TableCell className="max-w-64 truncate">{invoice.subject}</TableCell>
                <TableCell className="text-right tabular-nums">{formatCurrency(invoice.total)}</TableCell>
                <TableCell className="text-right tabular-nums">{formatCurrency(invoice.balance)}</TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </div>
  );
}
