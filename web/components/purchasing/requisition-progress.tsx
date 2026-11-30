'use client';

import { formatMoney, zeroPriceEffect, type RequisitionDetail } from '@texasrenters/shared';
import { CheckIcon, PackageIcon, TriangleAlertIcon } from 'lucide-react';
import Link from 'next/link';

import { FastTab } from '@/components/purchasing/nav-kit';
import { CELL_TEXT, RowNumber, Sheet, SheetBody, SheetHead, type SheetColumn } from '@/components/purchasing/sheet-grid';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { formatCount, formatDateTime, formatDay } from '@/lib/format';
import { nextSteps, type NextStep } from '@/lib/requisition-next-steps';
import { cn } from '@/lib/utils';

/**
 * What happens next, on a requisition's page (approved on the canvas
 * 2026-11-30): what has been done, whose turn it is now, and what is still to
 * come -- with the step that puts the goods into stock named -- and a warning
 * for an order line with no price before it is received.
 */
export function WhatHappensNext({ requisition, whoApproves }: { requisition: RequisitionDetail; whoApproves: string }) {
  const { lead, more, steps } = nextSteps(requisition, whoApproves);
  const unpriced = requisition.unpriced ?? [];
  return (
    <FastTab title="What Happens Next">
      <div className="grid gap-3">
        <p className="text-sm">
          <strong className="text-heading font-semibold">{lead}</strong>
          {more ? ` ${more}` : null}
        </p>
        {steps.length ? (
          <ol aria-label="Its steps, in order" className="grid">
            {steps.map((step, index) => (
              <StepRow key={step.key} n={index + 1} step={step} />
            ))}
          </ol>
        ) : null}
        {unpriced.map((arrival) => {
          const order = arrival.order.number ?? 'the draft order';
          return (
            <Alert key={`${arrival.order.id}-${arrival.item.id}`} variant="warning">
              <TriangleAlertIcon aria-hidden="true" />
              <AlertDescription>
                <p>
                  <strong>
                    {order} has no price on {arrival.item.code} ($0.00).
                  </strong>{' '}
                  {zeroPriceEffect(arrival.item.code, arrival.stillToCome, arrival.averageCostCents, arrival.averageCostAfterCents)} Set the price with Change the order on{' '}
                  <Link className="underline underline-offset-4" href={`/purchasing/orders/${arrival.order.id}`}>
                    {order}
                  </Link>{' '}
                  before it is received.
                </p>
              </AlertDescription>
            </Alert>
          );
        })}
      </div>
    </FastTab>
  );
}

function StepRow({ step, n }: { step: NextStep; n: number }) {
  const now = step.state === 'now';
  return (
    <li aria-current={now ? 'step' : undefined} className={cn('flex flex-wrap items-center gap-3 border-t py-2.5 first:border-t-0', now ? 'bg-info/10 -mx-3 px-3' : '')}>
      <span
        aria-hidden="true"
        className={cn(
          'flex size-6 shrink-0 items-center justify-center rounded-full border text-xs font-semibold',
          step.state === 'done' ? 'border-success bg-success/15 text-success' : now ? 'border-primary bg-primary text-primary-foreground' : 'text-muted-foreground',
        )}
      >
        {step.state === 'done' ? <CheckIcon className="size-3.5" /> : n}
      </span>
      <span className="grid min-w-0 flex-[1_1_20rem] gap-0.5 text-sm">
        <span className="flex flex-wrap items-center gap-2">
          {now ? <Badge>Now</Badge> : null}
          <span className={cn('font-medium', step.state === 'todo' ? 'text-muted-foreground' : 'text-heading')}>{step.title}</span>
          {step.state === 'done' ? <span className="sr-only">(done)</span> : step.state === 'todo' ? <span className="sr-only">(still to come)</span> : null}
        </span>
        {step.detail ? <span className={cn('text-muted-foreground text-xs', step.stocks && step.state !== 'done' ? 'text-foreground' : '')}>{step.detail}</span> : null}
      </span>
      {now && step.orders?.length ? (
        <span className="flex flex-wrap gap-2">
          {step.orders.map((order) => (
            <Button asChild key={order.id} size="sm" variant="outline">
              <Link href={`/purchasing/orders/${order.id}`}>{order.label}</Link>
            </Button>
          ))}
        </span>
      ) : null}
    </li>
  );
}

const INTO_STOCK_COLUMNS: readonly SheetColumn[] = [
  { key: 'receipt', label: 'Receipt', width: 'w-32' },
  { key: 'day', label: 'Day', width: 'w-32' },
  { key: 'item', label: 'Item Code', width: 'w-32' },
  { key: 'description', label: 'Description', width: 'w-64' },
  { key: 'place', label: 'Into', width: 'w-40' },
  { key: 'quantity', label: 'Quantity', numeric: true, width: 'w-24' },
  { key: 'cost', label: 'Cost of One', numeric: true, width: 'w-28' },
  { key: 'value', label: 'Value', numeric: true, width: 'w-28' },
  { key: 'by', label: 'Received By', width: 'w-48' },
  { key: 'history', label: 'Item history', labelHidden: true, width: 'w-28' },
];

/**
 * Into Stock (approved on the canvas 2026-11-30): each receipt that brought
 * this requisition's items in -- its share only -- linked to the item's
 * history. A reversed receipt stays, struck through, and counts for nothing.
 */
export function IntoStockTab({ requisition }: { requisition: RequisitionDetail }) {
  const rows = requisition.intoStock ?? [];
  const kept = rows.filter((row) => !row.reversed);
  const units = kept.reduce((sum, row) => sum + row.quantity, 0);
  const value = kept.reduce((sum, row) => sum + row.quantity * row.unitCostCents, 0);
  const onOrder = requisition.lines.reduce((sum, line) => sum + (line.progress?.onOrder ?? 0), 0);
  const stillToCome = requisition.lines.reduce((sum, line) => sum + (line.progress?.stillToCome ?? 0), 0);
  const orders = requisition.orders.map((order) => order.number ?? 'the draft order');
  const unitsWord = (count: number) => `${formatCount(count)} unit${count === 1 ? '' : 's'}`;
  return (
    <FastTab action={kept.length ? <span className="text-muted-foreground text-xs">{`${formatCount(units)} of ${formatCount(onOrder)} in stock · ${formatMoney(value)}`}</span> : undefined} title="Into Stock">
      {rows.length ? (
        <div className="grid gap-2">
          <Sheet label="What went into stock from this requisition">
            <SheetHead columns={INTO_STOCK_COLUMNS} />
            <SheetBody>
              {rows.map((row, index) => {
                const struck = row.reversed ? 'text-muted-foreground line-through' : '';
                return (
                  <tr key={row.id}>
                    <RowNumber n={index + 1} />
                    <td className={CELL_TEXT}>
                      <Link className="underline underline-offset-4" href={`/purchasing/orders/${row.order.id}`} title={`On ${row.order.number ?? 'its order'}`}>
                        {row.receipt}
                      </Link>
                      {row.reversed ? (
                        <Badge className="ml-1.5" title={row.reversed.reason} variant="outline">
                          Reversed
                        </Badge>
                      ) : null}
                    </td>
                    <td className={cn(CELL_TEXT, struck)}>{formatDay(row.receivedOn)}</td>
                    <td className={cn(CELL_TEXT, 'font-mono font-semibold', struck)}>
                      {row.item.code}
                      {row.item.deleted ? (
                        <Badge className="ml-1.5 font-sans" variant="outline">
                          Deleted
                        </Badge>
                      ) : null}
                    </td>
                    <td className={cn(CELL_TEXT, struck)}>{row.item.name}</td>
                    <td className={cn(CELL_TEXT, struck)}>{row.place.name}</td>
                    <td className={cn(CELL_TEXT, 'text-right tabular-nums', struck)}>{formatCount(row.quantity)}</td>
                    <td className={cn(CELL_TEXT, 'text-right tabular-nums', struck)}>{formatMoney(row.unitCostCents)}</td>
                    <td className={cn(CELL_TEXT, 'text-right tabular-nums', struck)}>{formatMoney(row.quantity * row.unitCostCents)}</td>
                    <td className={cn(CELL_TEXT, 'max-w-72 truncate')} title={row.reversed ? `Reversed ${formatDateTime(row.reversed.at)}: ${row.reversed.reason}` : undefined}>
                      {row.by}
                      {row.reversed ? <span className="text-muted-foreground text-xs">{` · reversed: ${row.reversed.reason}`}</span> : null}
                    </td>
                    <td className={CELL_TEXT}>
                      {row.item.deleted ? null : (
                        <Link className="underline underline-offset-4" href={`/inventory/items/${row.item.id}`}>
                          Item history
                        </Link>
                      )}
                    </td>
                  </tr>
                );
              })}
              <tr className="font-semibold">
                <td className="bg-muted/40 border" />
                <td className={cn(CELL_TEXT, 'text-heading')} colSpan={5}>
                  Into stock from this requisition
                </td>
                <td className={cn(CELL_TEXT, 'text-right tabular-nums')}>{formatCount(units)}</td>
                <td className={CELL_TEXT} />
                <td className={cn(CELL_TEXT, 'text-right tabular-nums')}>{formatMoney(value)}</td>
                <td className={CELL_TEXT} colSpan={2} />
              </tr>
            </SheetBody>
          </Sheet>
          <p className="text-muted-foreground text-xs">
            Only this requisition&rsquo;s share. When an order line carries several requisitions, what arrives goes to the oldest first, as on the order. A reversed receipt stays here, struck through, and counts for nothing.
          </p>
        </div>
      ) : (
        <p className="text-muted-foreground flex items-start gap-2 text-sm">
          <PackageIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
          <span>
            Nothing from this requisition has been received, so nothing is in stock from it yet.
            {stillToCome && orders.length ? ` ${unitsWord(stillToCome)} ${stillToCome === 1 ? 'is' : 'are'} still to come on ${orders.join(' and ')}.` : ''} Each receipt shows here once it is posted on the order.
          </span>
        </p>
      )}
    </FastTab>
  );
}
