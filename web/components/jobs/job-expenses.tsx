'use client';

import { JOB_RECEIPT_ACCEPT, JOB_RECEIPT_MAX_BYTES, type JobCostPerson, type JobExpense } from '@texasrenters/shared';
import { PaperclipIcon, PencilIcon, Trash2Icon } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';

import { centsOf, dollarsOf } from '@/components/jobs/job-time-entries';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Field, FieldGroup, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Sheet, SheetBody, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Textarea } from '@/components/ui/textarea';
import { usePermissions } from '@/lib/auth';
import { businessToday } from '@/lib/clock';
import { formatCurrency, formatDay } from '@/lib/format';
import { openReceipt, ReceiptNotKept, useRemoveJobExpense, useSaveJobExpense } from '@/lib/job-cost-queries';

const NOBODY = 'none';

/**
 * The expenses entered on this job in this app (the office, 2026-12-10, with
 * Jobber's "Add Expense"), under Jobber's own in the Expenses box: each tagged
 * as this app's, with its receipt when it has one. Nothing is sent to Jobber.
 */
export function JobExpenses({ jobberJobId, expenses, people }: { jobberJobId: string; expenses: JobExpense[]; people: JobCostPerson[] }) {
  const canManage = usePermissions().has('inspections:manage');
  const remove = useRemoveJobExpense(jobberJobId);
  const [editing, setEditing] = useState<JobExpense | 'new' | null>(null);

  return (
    <div className="space-y-2">
      {expenses.length ? (
        <div className="overflow-x-auto">
          <Table aria-label="Expenses added in this app">
            <TableHeader>
              <TableRow>
                <TableHead>Item</TableHead>
                <TableHead>Date</TableHead>
                <TableHead className="text-right">Amount</TableHead>
                {canManage ? <TableHead className="w-20" /> : null}
              </TableRow>
            </TableHeader>
            <TableBody>
              {expenses.map((expense) => (
                <TableRow key={expense.id}>
                  <TableCell>
                    <p className="font-medium">{expense.itemName}</p>
                    {expense.description ? <p className="text-muted-foreground whitespace-pre-line">{expense.description}</p> : null}
                    <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs">
                      <Badge variant="outline">Added in this app</Badge>
                      {expense.accountingCode ? <span className="text-muted-foreground">Code {expense.accountingCode}</span> : null}
                      {expense.reimburseTo ? <span className="text-muted-foreground">Pay back {expense.reimburseTo.name}</span> : null}
                      {expense.receipt ? (
                        <Button
                          className="h-auto p-0 text-xs"
                          onClick={() => void openReceipt(expense.id).catch(() => toast.error('The receipt could not be opened.'))}
                          variant="link"
                        >
                          <PaperclipIcon className="size-3" />
                          Receipt
                        </Button>
                      ) : null}
                    </div>
                  </TableCell>
                  <TableCell className="whitespace-nowrap">{formatDay(expense.date, 'long')}</TableCell>
                  <TableCell className="text-right tabular-nums">{formatCurrency(expense.totalCents / 100)}</TableCell>
                  {canManage ? (
                    <TableCell className="text-right whitespace-nowrap">
                      <Button aria-label={`Edit ${expense.itemName}`} onClick={() => setEditing(expense)} size="icon" variant="ghost">
                        <PencilIcon />
                      </Button>
                      <Button
                        aria-label={`Delete ${expense.itemName}`}
                        disabled={remove.isPending}
                        onClick={() =>
                          remove.mutate(expense.id, {
                            onSuccess: () => toast.success('Expense deleted'),
                            onError: (error) => toast.error(error instanceof Error ? error.message : 'It could not be deleted.'),
                          })
                        }
                        size="icon"
                        variant="ghost"
                      >
                        <Trash2Icon />
                      </Button>
                    </TableCell>
                  ) : null}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      ) : null}
      {canManage ? (
        <div className="flex justify-end">
          <Button className="h-auto p-0" onClick={() => setEditing('new')} variant="link">
            Add Expense
          </Button>
        </div>
      ) : null}
      {editing ? (
        <ExpenseSheet expense={editing === 'new' ? null : editing} jobberJobId={jobberJobId} onClose={() => setEditing(null)} people={people} />
      ) : null}
    </div>
  );
}

/** Jobber's "New expense" panel, in this app. */
function ExpenseSheet({
  jobberJobId,
  expense,
  people,
  onClose,
}: {
  jobberJobId: string;
  expense: JobExpense | null;
  people: JobCostPerson[];
  onClose: () => void;
}) {
  const save = useSaveJobExpense(jobberJobId);
  const [date, setDate] = useState(expense?.date ?? businessToday());
  const [itemName, setItemName] = useState(expense?.itemName ?? '');
  const [description, setDescription] = useState(expense?.description ?? '');
  const [total, setTotal] = useState(expense ? dollarsOf(expense.totalCents) : '0.00');
  const [code, setCode] = useState(expense?.accountingCode ?? '');
  const [reimburseTo, setReimburseTo] = useState(expense?.reimburseTo?.id ?? NOBODY);
  const [receipt, setReceipt] = useState<File | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const submit = () => {
    setProblem(null);
    const totalCents = centsOf(total);
    if (!itemName.trim()) return setProblem('Give the item name.');
    if (totalCents === null) return setProblem('Give the total as an amount, like 45.99.');
    if (receipt && receipt.size > JOB_RECEIPT_MAX_BYTES) return setProblem('A receipt is at most 10 MB.');
    save.mutate(
      {
        id: expense?.id,
        input: {
          date,
          itemName: itemName.trim(),
          description: description.trim() || null,
          totalCents,
          accountingCode: code.trim() || null,
          reimburseToId: reimburseTo === NOBODY ? null : reimburseTo,
        },
        receipt,
      },
      {
        onSuccess: () => {
          toast.success(expense ? 'Expense saved' : 'Expense added', { description: 'In this app only. Nothing was sent to Jobber.' });
          onClose();
        },
        onError: (error) => {
          if (error instanceof ReceiptNotKept) {
            toast.error('The expense was saved, but not its receipt', { description: error.message });
            return onClose();
          }
          setProblem(error instanceof Error ? error.message : 'It could not be saved.');
        },
      },
    );
  };

  return (
    <Sheet onOpenChange={(open) => (open ? undefined : onClose())} open>
      <SheetContent>
        <SheetHeader>
          <SheetTitle>{expense ? 'Edit expense' : 'New expense'}</SheetTitle>
          <SheetDescription>Kept in this app with the job. It is not sent to Jobber.</SheetDescription>
        </SheetHeader>
        <SheetBody>
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor="expense-date">Date</FieldLabel>
              <Input id="expense-date" onChange={(event) => setDate(event.target.value)} type="date" value={date} />
            </Field>
            <Field>
              <FieldLabel htmlFor="expense-item">Item name</FieldLabel>
              <Input id="expense-item" maxLength={200} onChange={(event) => setItemName(event.target.value)} value={itemName} />
            </Field>
            <Field>
              <FieldLabel htmlFor="expense-description">Description</FieldLabel>
              <Textarea id="expense-description" onChange={(event) => setDescription(event.target.value)} value={description} />
            </Field>
            <Field>
              <FieldLabel htmlFor="expense-total">Total ($)</FieldLabel>
              <Input id="expense-total" inputMode="decimal" onChange={(event) => setTotal(event.target.value)} value={total} />
            </Field>
            <Field>
              <FieldLabel htmlFor="expense-code">Accounting code</FieldLabel>
              <Input id="expense-code" maxLength={100} onChange={(event) => setCode(event.target.value)} value={code} />
            </Field>
            <Field>
              <FieldLabel htmlFor="expense-reimburse">Reimburse to</FieldLabel>
              <Select onValueChange={setReimburseTo} value={reimburseTo}>
                <SelectTrigger id="expense-reimburse">
                  <SelectValue placeholder="Not reimbursable" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={NOBODY}>Not reimbursable</SelectItem>
                  {people.map((person) => (
                    <SelectItem key={person.id} value={person.id}>
                      {person.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
            <Field>
              <FieldLabel htmlFor="expense-receipt">Receipt</FieldLabel>
              <Input
                accept={JOB_RECEIPT_ACCEPT}
                id="expense-receipt"
                onChange={(event) => setReceipt(event.target.files?.[0] ?? null)}
                type="file"
              />
              <p className="text-muted-foreground text-xs">
                {expense?.receipt && !receipt ? `Has ${expense.receipt.fileName}; a new one takes its place. ` : ''}A photo or a PDF, at most 10 MB.
              </p>
            </Field>
            {problem ? (
              <p className="text-destructive text-sm" role="alert">
                {problem}
              </p>
            ) : null}
          </FieldGroup>
        </SheetBody>
        <SheetFooter>
          <Button onClick={onClose} variant="outline">
            Cancel
          </Button>
          <Button disabled={save.isPending} onClick={submit}>
            {save.isPending ? 'Saving…' : 'Save Expense'}
          </Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}
