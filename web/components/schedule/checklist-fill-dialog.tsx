'use client';

import {
  ANSWERABLE_KINDS,
  answerableCount,
  type ChecklistAnswer,
  type ChecklistAnswersInput,
  type ChecklistItem,
  type VisitChecklistFill,
} from '@texasrenters/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';

import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { api } from '@/lib/api';
import { usePermissions } from '@/lib/auth';
import { formatDateTime } from '@/lib/format';

/**
 * A checklist filled in on a visit (the office, 2026-12-22, of what was still
 * missing beside Jobber: "okay do it make sure it is done"). The checklist as
 * its editor laid it out -- a section over its questions -- each question with
 * the box its kind takes, and Save.
 *
 * The answers are the visit's own and are saved whole: an emptied box takes
 * its answer away. Pictures and a signature are taken on the phone, so a line
 * of either kind is drawn and says so. One read of this app's own rows as it
 * opens and one write on Save; nothing is sent to Jobber.
 */

const fillPath = (inspectionId: string, checklistId: string) =>
  `/api/v1/admin/inspections/${encodeURIComponent(inspectionId)}/checklists/${encodeURIComponent(checklistId)}`;
const fillKey = (inspectionId: string, checklistId: string) => ['admin', 'inspections', inspectionId, 'checklists', checklistId] as const;

/** Said on a line this app does not answer on the web. */
export const ON_THE_PHONE = 'Taken on the phone: not here yet';

/** What a box holds while it is typed in: text for everything but a tick. */
type Draft = string | boolean;

const draftOf = (item: ChecklistItem, answer: ChecklistAnswer | undefined): Draft =>
  item.kind === 'CHECKBOX' ? answer?.value === true : answer === undefined ? '' : String(answer.value);

/** The answers as they are saved: a number as a number, and a box with nothing in it left out. */
export function answersOfDrafts(items: readonly ChecklistItem[], drafts: ReadonlyMap<number, Draft>): { answers: ChecklistAnswer[] } | { problem: string } {
  const answers: ChecklistAnswer[] = [];
  for (const [index, item] of items.entries()) {
    if (!ANSWERABLE_KINDS.includes(item.kind)) continue;
    const draft = drafts.get(index);
    if (draft === undefined) continue;
    if (typeof draft === 'boolean') {
      if (draft) answers.push({ index, label: item.label, value: true });
      continue;
    }
    if (!draft.trim()) continue;
    if (item.kind === 'NUMBER') {
      const number = Number(draft);
      if (!Number.isFinite(number)) return { problem: `${item.label} takes a number.` };
      answers.push({ index, label: item.label, value: number });
    } else answers.push({ index, label: item.label, value: draft.trim() });
  }
  return { answers };
}

export function ChecklistFillDialog({
  inspectionId,
  checklist,
  onClose,
}: {
  inspectionId: string;
  /** The one to fill in; null shuts the window. */
  checklist: { id: string; name: string } | null;
  onClose: () => void;
}) {
  return (
    <Dialog onOpenChange={(open) => (open ? undefined : onClose())} open={checklist !== null}>
      <DialogContent className="flex max-h-[90vh] w-[38rem] max-w-[calc(100vw-2rem)] flex-col gap-0 overflow-hidden p-0 sm:max-w-[38rem]">
        <div className="shrink-0 border-b px-5 py-4">
          <DialogTitle className="text-heading text-xl">{checklist?.name ?? 'Checklist'}</DialogTitle>
        </div>
        {/* Mounted as it opens, so it starts from what is saved and not from what was typed last. */}
        {checklist ? <Fill checklistId={checklist.id} inspectionId={inspectionId} onClose={onClose} /> : null}
      </DialogContent>
    </Dialog>
  );
}

function Fill({ inspectionId, checklistId, onClose }: { inspectionId: string; checklistId: string; onClose: () => void }) {
  const client = useQueryClient();
  const canSave = usePermissions().has('inspections:manage');
  const read = useQuery({
    queryKey: fillKey(inspectionId, checklistId),
    queryFn: ({ signal }) => api<VisitChecklistFill>(fillPath(inspectionId, checklistId), { signal }),
    // Read each time it is opened: what is typed starts from what is saved now.
    staleTime: 0,
    gcTime: 0,
  });
  const save = useMutation({
    mutationFn: (input: ChecklistAnswersInput) => api<VisitChecklistFill>(fillPath(inspectionId, checklistId), { method: 'PUT', body: JSON.stringify(input) }),
    onSuccess: () => {
      // The visit's own copy counts what is answered.
      void client.invalidateQueries({ queryKey: ['admin', 'inspections', inspectionId, 'visit-extras'] });
      onClose();
    },
  });
  /** Only the boxes touched; one untouched shows what is saved. */
  const [typed, setTyped] = useState<ReadonlyMap<number, Draft>>(new Map());
  const [problem, setProblem] = useState<string | null>(null);

  if (read.isLoading) return <p className="text-muted-foreground px-5 py-6">Reading…</p>;
  if (read.isError || !read.data)
    return (
      <p className="text-destructive px-5 py-6" role="alert">
        {read.error instanceof Error ? read.error.message : 'The checklist could not be read.'}
      </p>
    );

  const { checklist, answers, savedAt, savedBy } = read.data;
  const saved = new Map(answers.map((answer) => [answer.index, answer] as const));
  const valueOf = (index: number, item: ChecklistItem): Draft => typed.get(index) ?? draftOf(item, saved.get(index));
  const set = (index: number, value: Draft) => setTyped((before) => new Map(before).set(index, value));

  const submit = () => {
    const all = new Map(checklist.items.map((item, index) => [index, valueOf(index, item)] as const));
    const made = answersOfDrafts(checklist.items, all);
    if ('problem' in made) return setProblem(made.problem);
    setProblem(null);
    save.mutate({ answers: made.answers });
  };

  return (
    <form
      className="flex min-h-0 flex-1 flex-col text-sm"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-5 py-4">
        {checklist.items.length === 0 ? <p className="text-muted-foreground">This checklist asks nothing yet.</p> : null}
        {checklist.items.map((item, index) => {
          const id = `checklist-line-${index}`;
          if (item.kind === 'SECTION')
            return (
              <h3 className="text-heading border-b pt-2 pb-1 font-semibold first:pt-0" key={index}>
                {item.label}
              </h3>
            );
          if (!ANSWERABLE_KINDS.includes(item.kind))
            return (
              <div className="space-y-1" key={index}>
                <p className="font-medium">{item.label}</p>
                <p className="text-muted-foreground text-xs italic">{ON_THE_PHONE}</p>
              </div>
            );
          const value = valueOf(index, item);
          if (item.kind === 'CHECKBOX')
            return (
              <label className="flex w-fit cursor-pointer items-center gap-2" key={index}>
                <Checkbox checked={value === true} disabled={!canSave} onCheckedChange={(ticked) => set(index, ticked === true)} />
                {item.label}
              </label>
            );
          const text = typeof value === 'string' ? value : '';
          return (
            <div className="space-y-1" key={index}>
              <label className="font-medium" htmlFor={id}>
                {item.label}
              </label>
              {item.kind === 'LONG_ANSWER' ? (
                <Textarea className="min-h-20" disabled={!canSave} id={id} maxLength={4000} onChange={(event) => set(index, event.target.value)} value={text} />
              ) : item.kind === 'DROPDOWN' ? (
                // "none" stands for no choice: the select has no empty value of its own.
                <Select disabled={!canSave} onValueChange={(choice) => set(index, choice === 'none' ? '' : choice)} value={text || 'none'}>
                  <SelectTrigger aria-label={item.label} className="w-full" id={id}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">Choose an option</SelectItem>
                    {[...new Set(item.options)].map((option) => (
                      <SelectItem key={option} value={option}>
                        {option}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              ) : (
                <Input
                  disabled={!canSave}
                  id={id}
                  inputMode={item.kind === 'NUMBER' ? 'decimal' : undefined}
                  maxLength={item.kind === 'SHORT_ANSWER' ? 4000 : undefined}
                  onChange={(event) => set(index, event.target.value)}
                  type={item.kind === 'NUMBER' ? 'number' : item.kind === 'DATE' ? 'date' : 'text'}
                  value={text}
                />
              )}
            </div>
          );
        })}
      </div>
      <div className="shrink-0 space-y-2 border-t px-5 py-3">
        {problem || save.isError ? (
          <p className="text-destructive" role="alert">
            {problem ?? (save.error instanceof Error ? save.error.message : 'The checklist could not be saved.')}
          </p>
        ) : null}
        <div className="flex items-center gap-2">
          <p className="text-muted-foreground min-w-0 flex-1 text-xs">
            {savedAt
              ? `${answers.length} of ${answerableCount(checklist.items)} answered · saved ${formatDateTime(savedAt)}${savedBy ? ` by ${savedBy}` : ''}`
              : 'Not filled in yet'}
          </p>
          <Button disabled={save.isPending} onClick={onClose} type="button" variant="outline">
            {canSave ? 'Cancel' : 'Close'}
          </Button>
          {canSave ? (
            <Button disabled={save.isPending} type="submit">
              {save.isPending ? 'Saving…' : 'Save'}
            </Button>
          ) : null}
        </div>
      </div>
    </form>
  );
}
